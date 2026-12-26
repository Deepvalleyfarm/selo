package selo.Nachipa01.ui.screens.auto

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import selo.Nachipa01.ui.components.*
import selo.Nachipa01.ui.theme.Selo

/** One place for the whole automotive ecosystem: vehicle rental, fleet management, car services and electrification. */
@Composable
fun AutomotiveHubScreen(onBack: () -> Unit, go: (String) -> Unit) {
    @Composable fun Row1(icon: ImageVector, title: String, sub: String, route: String) = Row(Modifier.fillMaxWidth().clickable { go(route) }.padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(icon, null, tint = Selo.Red); Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) { Text(title, fontWeight = FontWeight.Bold); Sub(sub) }
        Icon(Icons.Outlined.ChevronRight, null, tint = Selo.Mute)
    }
    AutoPage("Automotive", "Vehicle rental · fleet management · car services · electrification", onBack) {
        SeloCard {
            H("Vehicle rental")
            Row1(Icons.Outlined.DirectionsCar, "Hire a car", "Self-drive or with a driver · verified operators", "hire")
            Row1(Icons.Outlined.Receipt, "My car hires", "Bookings, quotations, payments, agreements", "hireBookings/customer")
            Row1(Icons.Outlined.Groups, "Company car hire", "Book for work · approvals · spend", "hireCorporate")
        }
        SeloCard {
            H("Fleet management (car hire operators)")
            Row1(Icons.Outlined.Key, "Rent out your cars", "Operator profile and verification", "hireOperator")
            Row1(Icons.Outlined.DirectionsCar, "My hire fleet", "Vehicles, subscriptions, maintenance, documents", "hireFleet")
            Row1(Icons.Outlined.Dashboard, "Fleet dashboard", "Earnings, pick-ups, returns, money held", "hireDashboard")
            Row1(Icons.Outlined.PersonAdd, "New walk-in hire", "Counter booking · payment request · invoice and receipt", "hireWalkIn")
            Row1(Icons.Outlined.Receipt, "Hire requests", "Confirm, quote, inspect, settle", "hireBookings/operator")
            Row1(Icons.Outlined.Groups, "Team and branches", "Staff roles: manager, agent, inspector, finance", "hireTeam")
            Row1(Icons.Outlined.Insights, "Vehicle profitability", "Earned vs maintenance and subscription costs", "hireProfit")
            Row1(Icons.Outlined.Handshake, "Owner agreements", "Manage owners' cars for a share of earnings", "hireAgreements")
            Row1(Icons.Outlined.AutoAwesome, "Fleet assistant", "Advice from your own records", "hireAssistant")
        }
        SeloCard {
            H("Car services")
            Row1(Icons.Outlined.Search, "Find a mechanic or workshop", "Quotes, job card, pay held until done", "services")
            Row1(Icons.Outlined.Warning, "Roadside help now", "Breakdown, battery, tyre, towing", "svcRoadside")
            Row1(Icons.Outlined.Receipt, "My service jobs", "Quotes, payments, job cards", "svcJobs/customer")
            Row1(Icons.Outlined.Storefront, "Offer car services", "Register as a mechanic or roadside provider", "svcProviderSetup")
        }
        SeloCard {
            H("Electrification")
            Row1(Icons.Outlined.Bolt, "EV charging stations", "Find a charger by connector · report status", "evStations")
            Row1(Icons.Outlined.AddLocation, "Add a charging station", "For station owners", "evStationAdd")
            Row1(Icons.Outlined.ElectricCar, "EV maintenance & charger installation", "High-voltage qualified providers only", "services")
        }
    }
}
