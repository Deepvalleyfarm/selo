package selo.Nachipa01.ui.components

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.width
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ChevronRight
import androidx.compose.material.icons.outlined.LocalShipping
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
            Column(Modifier.weight(1f)) { Text("Send a parcel (goods)", fontWeight = FontWeight.Bold); Sub("Goods only, by motorbike up to van · track parcels and see your history. For people, use Ride.") }
            Icon(Icons.Outlined.ChevronRight, null, tint = Selo.Mute)
        }
    }
}
