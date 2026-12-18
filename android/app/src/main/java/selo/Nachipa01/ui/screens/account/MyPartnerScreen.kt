package selo.Nachipa01.ui.screens.account

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import selo.Nachipa01.domain.PartnerCode
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.components.*
import selo.Nachipa01.ui.theme.Selo

@Suppress("UNCHECKED_CAST") private fun Any?.mp(): Map<String, Any?> = (this as? Map<String, Any?>) ?: emptyMap()
private fun Any?.str(): String = this?.toString() ?: ""

/**
 * "My SeloNaChipa partner": the local partner this account is linked to (the first partner code used at sign-up) and how
 * to reach them for help. Without a partner, a code can still be added for a short time after signing up.
 */
@Composable
fun MyPartnerScreen(onBack: () -> Unit) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    val ctx = LocalContext.current
    var d by remember { mutableStateOf<Map<String, Any?>?>(null) }
    var err by remember { mutableStateOf<String?>(null) }
    var code by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var msg by remember { mutableStateOf<String?>(null) }
    var reload by remember { mutableIntStateOf(0) }
    LaunchedEffect(reload) { runCatching { app.backend.growth("me_partner").mp() }.onSuccess { d = it }.onFailure { err = it.message ?: "Couldn't load your partner." } }
    Column(Modifier.fillMaxSize().background(Selo.Surface)) {
        SeloHeader("My SeloNaChipa partner", "Your local partner for help and support", onBack = onBack)
        val data = d
        when {
            data == null && err != null -> Text(err!!, color = Selo.Mute, modifier = Modifier.padding(24.dp))
            data == null -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = Selo.Red) }
            else -> Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(14.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                if (data["linked"] == true) {
                    val p = data["partner"].mp()
                    val s = p["support"].mp()
                    SeloCard {
                        Text("You're connected to", color = Selo.Mute, fontSize = 13.sp)
                        Text(p["name"].str().ifBlank { "your partner" }, fontWeight = FontWeight.Bold, fontSize = 20.sp)
                        Text("They signed you up for SeloNaChipa and are your local partner for help and support. This link stays with your account.", color = Selo.Mute, fontSize = 13.sp)
                        if (data["code"].str().isNotBlank()) Text("Partner code ${data["code"].str()}", fontSize = 12.sp, color = Selo.Mute)
                    }
                    if (s.isNotEmpty()) SeloCard {
                        Text("Contact your partner", fontWeight = FontWeight.SemiBold)
                        s["hours"].str().takeIf { it.isNotBlank() }?.let { Text("Open $it", color = Selo.Mute, fontSize = 13.sp) }
                        s["officeAddress"].str().takeIf { it.isNotBlank() }?.let { Text(it, color = Selo.Mute, fontSize = 13.sp) }
                        Spacer(Modifier.height(10.dp))
                        s["phone"].str().takeIf { it.isNotBlank() }?.let { ph -> OutlineButton("Call $ph", Modifier.padding(bottom = 8.dp)) { ctx.startActivity(Intent(Intent.ACTION_DIAL, Uri.parse("tel:$ph"))) } }
                        s["whatsapp"].str().takeIf { it.isNotBlank() }?.let { wa -> OutlineButton("WhatsApp", Modifier.padding(bottom = 8.dp)) { ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://wa.me/${wa.filter { it.isDigit() }}"))) } }
                        s["email"].str().takeIf { it.isNotBlank() }?.let { em -> OutlineButton("Email $em") { ctx.startActivity(Intent(Intent.ACTION_SENDTO, Uri.parse("mailto:$em"))) } }
                    } else SeloCard { Text("Your partner's contact details will show here once SeloNaChipa has approved them. You can always reach SeloNaChipa support from Help.", color = Selo.Mute, fontSize = 13.sp) }
                } else {
                    SeloCard {
                        Text("You're not connected to a partner", fontWeight = FontWeight.SemiBold)
                        Text("SeloNaChipa support helps you directly. Partners are local businesses that sign people up and support them.", color = Selo.Mute, fontSize = 13.sp)
                    }
                    if (data["canAddCode"] == true) SeloCard {
                        Text("Have a partner code?", fontWeight = FontWeight.SemiBold)
                        Text("You can add one within ${(data["lateClaimHours"] as? Number)?.toInt() ?: 72} hours of signing up, before your first order, ride or delivery. It can't be changed later.", color = Selo.Mute, fontSize = 13.sp)
                        SeloField("Partner code", code, { code = it.uppercase() }, placeholder = "PZM-7KQ3XD")
                        PrimaryButton("Add partner code", enabled = PartnerCode.isPartnerCode(code) && !busy, loading = busy, whyDisabled = "Enter a partner code, like PZM-7KQ3XD.") {
                            busy = true; msg = null
                            scope.launch {
                                runCatching { app.backend.growth("me_partnerClaim", mapOf("code" to PartnerCode.normalise(code))).mp() }
                                    .onSuccess { msg = "You're now connected to ${it["partner"].str()}."; reload++ }.onFailure { msg = it.message ?: "That code can't be used." }
                                busy = false
                            }
                        }
                        msg?.let { Text(it, fontSize = 13.sp) }
                    }
                }
            }
        }
    }
}
