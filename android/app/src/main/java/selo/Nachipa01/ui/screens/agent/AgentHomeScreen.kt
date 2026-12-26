package selo.Nachipa01.ui.screens.agent

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import selo.Nachipa01.data.model.AccountStatus
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.components.*
import selo.Nachipa01.ui.theme.Selo

/** AG4: agent home. Tools are visible but locked until compliance approves the agent. */
@Composable
fun AgentHomeScreen(onLogout: () -> Unit, onAddListing: () -> Unit) {
    val app = LocalAppState.current
    val u = app.session.value
    val approved = u?.status == AccountStatus.ACTIVE
    val scope = rememberCoroutineScope()
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        HomeBand("Welcome, ${u?.firstName ?: ""}", "Agent account · ${u?.area ?: ""}",
            badge = { StatusChip(if (approved) "Verified" else "Pending", if (approved) Tone.OK else Tone.WARN) })
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            // Selo Ledger: commission balance, withdrawn in full to the agent's mobile money wallet
            var withdrawing by remember { mutableStateOf(false) }
            var walletKey by remember { mutableIntStateOf(0) }
            val wallet by selo.Nachipa01.ui.payments.rememberWalletStatus(walletKey)
            if (withdrawing) wallet?.let { w -> selo.Nachipa01.ui.payments.WithdrawSheet(w, null) { withdrawing = false; walletKey++ } }
            selo.Nachipa01.ui.components.HomeServiceTiles()
            WalletCard("Selo Ledger", "Your commission balance", wallet?.availableNgwee ?: 0, listOf(
                QuickAction(Icons.Outlined.Payments, if (wallet?.active != null) "In progress" else "Withdraw") {
                    val b = wallet?.block; if (b == null && wallet != null) withdrawing = true else app.fail(b ?: "Checking your balance…") },
                QuickAction(Icons.Outlined.Receipt, "Receipts") { app.navRequest.value = "receipts" },
                QuickAction(Icons.Outlined.Description, "Statement") { app.navRequest.value = "statement" },
                QuickAction(Icons.Outlined.Assessment, "Report") { app.navRequest.value = "report" }))
            if (!approved) {
                NoteBox("Verification in progress · 24–48 h", Tone.WARN)
                SeloCard {
                    ChecklistRow(StepState.DONE, "Fee paid · wallet verified")
                    ChecklistRow(StepState.RUNNING, "Documents under review")
                    ChecklistRow(StepState.WAITING, "Agent badge and referral links issued")
                }
                Text(if (approved) "Your tools" else "Unlocks after approval", fontWeight = FontWeight.ExtraBold)
            }
            selo.Nachipa01.ui.screens.account.GroupedHeadings(listOf("Agent tools", "Verified agent badge", "Automotive", "Parcels", "Account & support")) { group ->
                when (group) {
                    "Agent tools" -> {
                    // Agreements with sellers and My Sales & Transactions (agency/engine.ts). Commission is credited after delivery, never paid by the buyer to the agent.
                    val tools = listOf<Pair<Triple<ImageVector, String, String>, String?>>(
                        Triple(Icons.Outlined.GroupAdd, "Seller agreements", "Propose · accept · end") to "agency", Triple(Icons.Outlined.Add, "List for a seller", "Needs an active agreement") to null,
                        Triple(Icons.Outlined.Link, "Referral links", "selo.zm/a/…") to "growth", Triple(Icons.Outlined.Payments, "My sales & commissions", "Credited after delivery") to "agencySales")
                    tools.chunked(2).forEach { row ->
                        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            row.forEach { (tile, route) -> val (i, t, s) = tile
                                SeloCard(Modifier.weight(1f).alpha(if (approved) 1f else .45f).clickable {
                                    if (!approved) app.info("Unlocks once your agent account is approved.") else if (route != null) app.navRequest.value = route else onAddListing() }) {
                                    Icon(i, null, tint = Selo.Red); Text(t, fontWeight = FontWeight.ExtraBold, color = Selo.Red); Text(s, color = Selo.Mute)
                                }
                            }
                        }
                    }
                        if (approved) PrimaryButton("Add listing for a seller", onClick = onAddListing)
                        else LockedNote("You'll get a push notification once approved.")
                    }
                    "Verified agent badge" -> selo.Nachipa01.ui.screens.seller.BlueTickEntryCard(agent = true)
                    "Automotive" -> selo.Nachipa01.ui.components.AutomotiveCard()
"Parcels" -> selo.Nachipa01.ui.components.ParcelServicesCard()
                    else -> {
                        selo.Nachipa01.ui.screens.account.AccountSettingsCard(open = { app.navRequest.value = "account?r=$it" })
                        OutlineButton("Log out") { scope.launch { app.backend.logout(); onLogout() } }
                    }
                }
            }
            Spacer(Modifier.height(32.dp))
        }
    }
}
