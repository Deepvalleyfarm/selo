package selo.Nachipa01.ui.screens.seller

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.components.*
import selo.Nachipa01.ui.theme.Selo

/**
 * Seller profiles on one account: the shop, car sales and real estate. One login, PIN and Selo Ledger; each profile has
 * its own details, verification, listings and offers. The switcher sits at the top of each profile's dashboard.
 */
data class SellerProfileRow(val id: String, val label: String, val name: String, val entityLabel: String, val status: String, val listings: Int,
                            val route: String, val postRoute: String)

private fun Any?.str() = this as? String ?: ""
@Suppress("UNCHECKED_CAST") private fun Any?.rows() = (this as? List<Map<String, Any?>>).orEmpty()

fun parseProfiles(r: Map<*, *>): Pair<List<SellerProfileRow>, String> =
    r["profiles"].rows().map { SellerProfileRow(it["id"].str(), it["label"].str(), it["name"].str(), it["entityLabel"].str(), it["status"].str(),
        (it["listings"] as? Number)?.toInt() ?: 0, it["route"].str(), it["postRoute"].str()) } to (r["active"].str().ifBlank { "GENERAL" })

private fun iconOf(id: String): ImageVector = when (id) { "CAR" -> Icons.Outlined.DirectionsCar; "PROPERTY" -> Icons.Outlined.HomeWork; else -> Icons.Outlined.Storefront }

/** Opens the seller's last-used profile once per app start (the shop stays the default). */
object ProfileLanding { var done = false }

/** Chips to switch profile, plus "Add profile". [current] is the dashboard being shown. */
@Composable
fun ProfileSwitcher(current: String, landOnActive: Boolean = false) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    var rows by remember { mutableStateOf<List<SellerProfileRow>?>(null) }
    var busy by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(Unit) {
        val r = runCatching { app.backend.auto("seller_profiles") }.getOrNull() ?: return@LaunchedEffect
        val (list, active) = parseProfiles(r)
        rows = list
        if (landOnActive && !ProfileLanding.done) {
            ProfileLanding.done = true
            if (active != current) list.firstOrNull { it.id == active }?.let { app.navRequest.value = it.route }
        }
    }
    val list = rows ?: return
    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        list.forEach { p ->
            val on = p.id == current
            Row(Modifier.background(if (on) Selo.Red else Color.White, RoundedCornerShape(50)).border(1.dp, if (on) Selo.Red else Color(0xFFE5E7EB), RoundedCornerShape(50))
                .clickable(enabled = !on && busy == null) {
                    busy = p.id
                    scope.launch {
                        runCatching { app.backend.auto("seller_profileSwitch", mapOf("profile" to p.id)) }
                            .onSuccess { app.navRequest.value = p.route }.onFailure { app.toast.value = it.message }
                        busy = null
                    }
                }.padding(horizontal = 12.dp, vertical = 7.dp), verticalAlignment = Alignment.CenterVertically) {
                if (busy == p.id) CircularProgressIndicator(Modifier.size(14.dp), strokeWidth = 2.dp, color = Selo.Red)
                else Icon(iconOf(p.id), null, tint = if (on) Color.White else Selo.Red, modifier = Modifier.size(16.dp))
                Text("  ${p.label}", color = if (on) Color.White else Color(0xFF111827), fontWeight = FontWeight.Bold, fontSize = 13.sp)
            }
        }
        Row(Modifier.border(1.dp, Color(0xFFE5E7EB), RoundedCornerShape(50)).clickable { app.navRequest.value = "sellerProfiles" }.padding(horizontal = 12.dp, vertical = 7.dp),
            verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Outlined.Add, null, tint = Selo.Red, modifier = Modifier.size(16.dp))
            Text(if (list.size < 3) " Add profile" else " Profiles", fontWeight = FontWeight.Bold, fontSize = 13.sp, color = Selo.Red)
        }
    }
}

/** All my profiles, and adding a car or real estate profile as an individual or a company. */
@Composable
fun SellerProfilesScreen(onBack: () -> Unit) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    var r by remember { mutableStateOf<Map<*, *>?>(null) }
    var err by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(Unit) { runCatching { app.backend.auto("seller_profiles") }.onSuccess { r = it }.onFailure { err = it.message } }
    Column(Modifier.fillMaxSize().background(Selo.Surface)) {
        SeloHeader("My seller profiles", "One account · switch any time", onBack = onBack)
        val x = r
        if (x == null) { Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { if (err != null) NoteBox(err!!, Tone.BRAND) else CircularProgressIndicator(color = Selo.Red) }; return@Column }
        val (list, active) = parseProfiles(x)
        FormColumn(Modifier.verticalScroll(rememberScrollState())) {
            NoteBox(x["note"].str(), Tone.INFO)
            list.forEach { p ->
                SeloCard(Modifier.clickable {
                    scope.launch { runCatching { app.backend.auto("seller_profileSwitch", mapOf("profile" to p.id)) }
                        .onSuccess { app.navRequest.value = p.route }.onFailure { app.toast.value = it.message } }
                }) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(iconOf(p.id), null, tint = Selo.Red); Spacer(Modifier.width(10.dp))
                        Column(Modifier.weight(1f)) {
                            Text(p.name.ifBlank { p.label }, fontWeight = FontWeight.Bold)
                            Sub("${p.label} · ${p.entityLabel} · ${p.listings} listing${if (p.listings == 1) "" else "s"}")
                        }
                        if (p.id == active) StatusChip("Active", Tone.OK) else Text("Switch", color = Selo.Red, fontWeight = FontWeight.Bold)
                    }
                }
            }
            @Suppress("UNCHECKED_CAST") val canAdd = (x["canAdd"] as? List<Map<String, Any?>>).orEmpty()
            if (canAdd.isNotEmpty()) H("Add a profile", 16)
            canAdd.forEach { a ->
                Text(a["label"].str(), fontWeight = FontWeight.ExtraBold)
                @Suppress("UNCHECKED_CAST") (a["options"] as? List<Map<String, Any?>>).orEmpty().forEach { o ->
                    SeloCard(Modifier.clickable { app.navRequest.value = o["route"].str() }) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Icon(if (o["entity"] == "CORPORATE") Icons.Outlined.Business else Icons.Outlined.Person, null, tint = Selo.Red); Spacer(Modifier.width(10.dp))
                            Column(Modifier.weight(1f)) { Text(o["label"].str(), fontWeight = FontWeight.Bold); Sub(o["note"].str()) }
                            Icon(Icons.Outlined.ChevronRight, null, tint = Selo.Mute)
                        }
                    }
                }
            }
            Sub("Listings, offers and verification stay with the profile they belong to. Your earnings from every profile go to the same Selo Ledger.")
        }
    }
}
