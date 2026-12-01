package selo.Nachipa01.ui.screens.rider

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.components.OutlineButton
import selo.Nachipa01.ui.components.PrimaryButton
import selo.Nachipa01.ui.components.SeloCard
import selo.Nachipa01.ui.components.Sub
import selo.Nachipa01.ui.theme.Selo

/**
 * Courier fleet (Logistics Phase 4): a courier company can invite the rider into its own fleet. While in a fleet the
 * rider only receives that company's shipments; leaving returns them to the shared SeloNaChipa network.
 */
@Composable
fun FleetCard() {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    var data by remember { mutableStateOf<Map<String, Any?>?>(null) }
    var busy by remember { mutableStateOf(false) }
    fun load() = scope.launch { data = runCatching { app.backend.fleetMine() }.getOrNull() }
    LaunchedEffect(Unit) { load() }
    val d = data ?: return
    @Suppress("UNCHECKED_CAST") val fleet = d["fleet"] as? Map<String, Any?>
    @Suppress("UNCHECKED_CAST") val invites = (d["invites"] as? List<Map<String, Any?>>).orEmpty()
    if (fleet == null && invites.isEmpty()) return
    SeloCard {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("Courier fleet", fontWeight = FontWeight.Bold)
            if (fleet != null) {
                Sub("You ride for ${fleet["name"]}. You only receive their shipments; leave to get SeloNaChipa jobs again.")
                OutlineButton("Leave ${fleet["name"]}") {
                    if (!busy) { busy = true; scope.launch { runCatching { app.backend.fleetLeave() }.onSuccess { app.ok("You're back on the SeloNaChipa network") }.onFailure { app.fail(it.message ?: "Couldn't leave") }; busy = false; load() } }
                }
            }
            invites.forEach { inv ->
                Text("${inv["orgName"]} invites you to its fleet", fontSize = 14.sp)
                Sub("While in their fleet you only get their shipments, not other SeloNaChipa jobs.")
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    PrimaryButton("Accept", Modifier.weight(1f)) {
                        if (!busy) { busy = true; scope.launch { runCatching { app.backend.fleetRespond(inv["inviteId"] as String, true) }.onSuccess { app.ok("You joined ${inv["orgName"]}") }.onFailure { app.fail(it.message ?: "Couldn't join") }; busy = false; load() } }
                    }
                    OutlineButton("Decline", Modifier.weight(1f)) {
                        scope.launch { runCatching { app.backend.fleetRespond(inv["inviteId"] as String, false) }; load() }
                    }
                }
            }
        }
    }
}
