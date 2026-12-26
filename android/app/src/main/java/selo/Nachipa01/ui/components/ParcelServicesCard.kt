package selo.Nachipa01.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.PlayCircle
import androidx.compose.material.icons.outlined.ChevronRight
import androidx.compose.material.icons.outlined.DirectionsCar
import androidx.compose.material.icons.outlined.HomeWork
import androidx.compose.material.icons.outlined.LocalShipping
import androidx.compose.material.icons.outlined.LocalTaxi
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.unit.sp
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.theme.Selo

/** Parcel services for every account type (Logistics Phase 2): send, track and see parcel history. */
@Composable
fun ParcelServicesCard() {
    val app = LocalAppState.current
    SeloCard(Modifier.clickable { app.navRequest.value = "parcel" }) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Outlined.LocalShipping, null, tint = Selo.Red); Spacer(Modifier.width(10.dp))
            Column(Modifier.weight(1f)) { Text("Send a parcel (goods)", fontWeight = FontWeight.Bold); Sub("Small parcels by bicycle or motorbike, cargo by van or truck · track parcels and see your history.") }
            Icon(Icons.Outlined.ChevronRight, null, tint = Selo.Mute)
        }
    }
}

/**
 * Home screen services (v7.23): Send Parcel is always one tap from Home for every account; Book a Ride appears next to it
 * only where rides are switched on for the place the user registered (the server decides: guardian_status.tripsOn).
 */
@Composable
fun HomeServiceTiles(modifier: Modifier = Modifier) {
    val app = LocalAppState.current
    val rides = app.guardian.value?.tripsOn == true
    Column(modifier.fillMaxWidth()) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        ServiceTile("Send Parcel", "Small parcels or cargo", Icons.Outlined.LocalShipping, Modifier.weight(1f)) { app.navRequest.value = "parcelSend" }
        if (rides) ServiceTile("Book a Ride", "Ordinary or Luxury", Icons.Outlined.LocalTaxi, Modifier.weight(1f)) { app.navRequest.value = "tripBook" }
    }
    Spacer(Modifier.height(10.dp))
    ServiceTile("Cars & Property feed", "Swipe cars, homes, land and rentals picked for you", Icons.Outlined.PlayCircle, Modifier.fillMaxWidth()) { app.navRequest.value = "market" }
    ServiceTile("Cars for sale", "Verified dealers · negotiate · pay in installments into escrow", Icons.Outlined.DirectionsCar, Modifier.fillMaxWidth()) { app.navRequest.value = "cars" }
    ServiceTile("Automotive · rental, fleet & EV", "Hire a car · manage your hire fleet · car services · EV charging", Icons.Outlined.DirectionsCar, Modifier.fillMaxWidth()) { app.navRequest.value = "automotive" }
    ServiceTile("Car hire", "Self-drive or with a driver · verified operators · pay by mobile money", Icons.Outlined.DirectionsCar, Modifier.fillMaxWidth()) { app.navRequest.value = "hire" }
    ServiceTile("Car services & roadside help", "Mechanics, tyres, panel beaters · pay held until the job is done", Icons.Outlined.DirectionsCar, Modifier.fillMaxWidth()) { app.navRequest.value = "services" }
    Spacer(Modifier.height(10.dp))
    ServiceTile("Property · buy or rent", "Swipe homes, plots and offices · offers · instalments into escrow", Icons.Outlined.HomeWork, Modifier.fillMaxWidth()) { app.navRequest.value = "property" }
    }
}

@Composable
private fun ServiceTile(title: String, sub: String, icon: ImageVector, modifier: Modifier, onClick: () -> Unit) {
    Row(modifier.heightIn(min = 72.dp).clip(RoundedCornerShape(16.dp)).background(Selo.Red).clickable(onClickLabel = title, onClick = onClick).padding(14.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(40.dp).background(Color.White.copy(alpha = 0.18f), RoundedCornerShape(12.dp)), contentAlignment = Alignment.Center) {
            Icon(icon, null, tint = Color.White) }
        Spacer(Modifier.width(10.dp))
        Column(Modifier.weight(1f)) {
            Text(title, color = Color.White, fontWeight = FontWeight.ExtraBold, fontSize = 15.sp)
            Text(sub, color = Color.White.copy(alpha = 0.85f), fontSize = 11.5.sp, maxLines = 2)
        }
    }
}
