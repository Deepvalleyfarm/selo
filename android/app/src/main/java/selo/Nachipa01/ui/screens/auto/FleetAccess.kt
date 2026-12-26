package selo.Nachipa01.ui.screens.auto

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import selo.Nachipa01.ui.components.*
import selo.Nachipa01.ui.theme.Selo

/**
 * Fleet management (car hire operations) opens only once the "Rent out your cars" application is approved: the user's own
 * operator profile is verified, or they are staff of a verified operator. The server decides (hire_operatorGet → access)
 * and refuses new fleet business before approval as well.
 */
data class FleetAccess(val loaded: Boolean, val fleet: Boolean, val status: String, val role: String?, val operatorName: String?, val error: String? = null, val retry: () -> Unit = {})

@Composable
fun rememberFleetAccess(): FleetAccess {
    val (d, err, retry) = rememberAuto("hire_operatorGet")
    val a = d?.get("access") as? Map<*, *>
    return FleetAccess(d != null, a?.get("fleet") == true, a?.get("status") as? String ?: "NONE", a?.get("role") as? String, a?.get("operatorName") as? String, err, retry)
}

fun applicationLabel(status: String): String = when (status) {
    "DRAFT" -> "Application started · finish and submit it"
    "PENDING" -> "Application submitted · waiting for approval"
    "UNDER_REVIEW" -> "More information needed · open to see what to fix"
    "REJECTED" -> "Not approved · fix the issues and submit again"
    "SUSPENDED" -> "Operator account suspended · contact support"
    else -> "Apply to list your cars: profile, documents, verification"
}

@Composable
private fun NavRow(icon: ImageVector, title: String, sub: String, onClick: () -> Unit) =
    Row(Modifier.fillMaxWidth().clickable(onClick = onClick).padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(icon, null, tint = Selo.Red); Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) { Text(title, fontWeight = FontWeight.Bold); Sub(sub) }
        Icon(Icons.Outlined.ChevronRight, null, tint = Selo.Mute)
    }

/** The whole Fleet management menu once approved; before that, only the application and its status. */
@Composable
fun FleetManagementSection(go: (String) -> Unit, access: FleetAccess = rememberFleetAccess()) {
    SeloCard {
        H("Fleet management (car hire operations)")
        when {
            !access.loaded && access.error != null -> NavRow(Icons.Outlined.Key, "Rent out your cars", access.error, { go("hireOperator") })
            !access.loaded -> Sub("Checking your operator status…")
            access.fleet -> {
                if (access.role != null && access.role != "owner") Sub("${access.role.replaceFirstChar { it.uppercase() }} at ${access.operatorName ?: "your operator"}")
                if (access.role == "owner") NavRow(Icons.Outlined.Key, "Operator profile", "Your verified car hire business", { go("hireOperator") })
                NavRow(Icons.Outlined.DirectionsCar, "My hire fleet", "Vehicles, subscriptions, maintenance, documents", { go("hireFleet") })
                NavRow(Icons.Outlined.Dashboard, "Fleet dashboard", "Earnings, pick-ups, returns, tracked cars", { go("hireDashboard") })
                NavRow(Icons.Outlined.PersonAdd, "New walk-in hire", "Counter booking · payment request · quotation, invoice, receipt", { go("hireWalkIn") })
                NavRow(Icons.Outlined.Receipt, "Hire requests", "Confirm, quote, inspect, settle", { go("hireBookings/operator") })
                NavRow(Icons.Outlined.Groups, "Team and branches", "Staff roles: manager, agent, inspector, finance", { go("hireTeam") })
                NavRow(Icons.Outlined.Insights, "Vehicle profitability", "Earned vs maintenance and subscription costs", { go("hireProfit") })
                NavRow(Icons.Outlined.Handshake, "Owner agreements", "Manage owners' cars for a share of earnings", { go("hireAgreements") })
                NavRow(Icons.Outlined.AutoAwesome, "Fleet assistant", "Advice from your own records", { go("hireAssistant") })
            }
            else -> {
                NavRow(Icons.Outlined.Key, "Rent out your cars", applicationLabel(access.status), { go("hireOperator") })
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Outlined.Lock, null, tint = Selo.Mute); Spacer(Modifier.width(8.dp))
                    Sub("Fleet management opens once your application is approved.")
                }
            }
        }
    }
}

/** Guards every fleet route, so links from other screens can't open fleet tools before approval. */
@Composable
fun FleetGate(onBack: () -> Unit, go: (String) -> Unit, content: @Composable () -> Unit) {
    val a = rememberFleetAccess()
    when {
        !a.loaded -> Loading(a.error, a.retry)
        a.fleet -> content()
        else -> AutoPage("Fleet management", "Car hire operations", onBack) {
            SeloCard {
                Icon(Icons.Outlined.Lock, null, tint = Selo.Red)
                H("Opens once you're approved")
                Sub("Fleet management is for approved car hire operators. ${applicationLabel(a.status)}.")
                PrimaryButton(if (a.status == "NONE") "Rent out your cars" else "Open my application") { go("hireOperator") }
            }
        }
    }
}
