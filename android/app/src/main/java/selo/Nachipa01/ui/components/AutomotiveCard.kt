package selo.Nachipa01.ui.components

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.theme.Selo

/** The Automotive heading's content on every profile: vehicle rental, fleet management, car services and EV charging. Same account for all roles. */
@Composable
fun AutomotiveCard() {
    val app = LocalAppState.current
    @Composable fun Item(icon: ImageVector, title: String, sub: String, route: String) =
        Row(Modifier.fillMaxWidth().clickable { app.navRequest.value = route }.padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(icon, null, tint = Selo.Red); Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) { Text(title, fontWeight = FontWeight.Bold); Sub(sub) }
            Icon(Icons.Outlined.ChevronRight, null, tint = Selo.Mute)
        }
    SeloCard {
        Item(Icons.Outlined.DirectionsCar, "Hire a car", "Self-drive or with a driver · verified operators", "hire")
        val access = selo.Nachipa01.ui.screens.auto.rememberFleetAccess()
        if (access.fleet) Item(Icons.Outlined.Dashboard, "Fleet management (car hire operations)", "Fleet, dashboard, walk-in hires, team, profitability", "automotive")
        else Item(Icons.Outlined.Key, "Rent out your cars", selo.Nachipa01.ui.screens.auto.applicationLabel(access.status), "hireOperator")
        Item(Icons.Outlined.Build, "Car services & roadside help", "Mechanics, tyres, towing · or offer your services", "services")
        Item(Icons.Outlined.Bolt, "EV charging stations", "Find a charger · add your station", "evStations")
        Item(Icons.Outlined.Apps, "Everything automotive", "All rental, fleet, services and electrification tools", "automotive")
    }
}
