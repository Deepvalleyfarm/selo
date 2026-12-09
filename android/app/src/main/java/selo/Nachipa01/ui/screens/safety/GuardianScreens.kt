package selo.Nachipa01.ui.screens.safety

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import selo.Nachipa01.data.model.*
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.components.*
import selo.Nachipa01.ui.theme.Selo

/**
 * Keeps the Guardian status fresh for the signed-in user and, while Guardian is on, sends a location heartbeat
 * every ~2 minutes (only if location is already allowed; it never prompts). The heartbeat is how a silent SOS or
 * a distress-PIN incident keeps a live position without anything showing on screen.
 */
@Composable
fun GuardianHeartbeat() {
    val app = LocalAppState.current
    val ctx = LocalContext.current
    val uid = app.session.value?.uid
    LaunchedEffect(uid) {
        app.guardian.value = null
        if (uid == null) return@LaunchedEffect
        var n = 0
        while (true) {
            if (n % 5 == 0) runCatching { app.backend.guardianStatus() }.onSuccess { app.guardian.value = it }
            n++
            if (app.guardian.value?.on == true && ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED)
                runCatching { currentFix(ctx, 8_000) }.getOrNull()?.let { f -> app.backend.guardianPing(f.lat, f.lng, f.accuracyM) }
            delay(120_000)
        }
    }
}

/** Country emergency numbers as call buttons (from the platform's per-country list). */
@Composable
fun EmergencyNumbersRow(numbers: List<EmergencyNumber>, light: Boolean = false) {
    val ctx = LocalContext.current
    if (numbers.isEmpty()) return
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
        numbers.take(3).forEach { n ->
            Button({ ctx.startActivity(Intent(Intent.ACTION_DIAL, Uri.parse("tel:${n.number}"))) }, Modifier.weight(1f),
                colors = ButtonDefaults.buttonColors(containerColor = if (light) Color.White else Selo.Ink), contentPadding = PaddingValues(horizontal = 6.dp, vertical = 8.dp)) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Text(n.label, fontSize = 11.sp, color = if (light) Selo.Red else Color.White)
                    Text(n.number, fontWeight = FontWeight.ExtraBold, color = if (light) Selo.Red else Color.White)
                }
            }
        }
    }
}

/** Guardian: SOS (visible or silent), live location share, trusted contacts with SMS verification, distress PIN. */
@Composable
fun GuardianScreen(onBack: () -> Unit) {
    val app = LocalAppState.current
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val haptic = LocalHapticFeedback.current
    val locator = rememberLocator()
    var st by remember { mutableStateOf(app.guardian.value) }
    var sending by remember { mutableStateOf<String?>(null) }
    var adding by remember { mutableStateOf(false) }
    var verifying by remember { mutableStateOf<GuardianContact?>(null) }
    var pinSheet by remember { mutableStateOf(false) }
    suspend fun reload() { runCatching { app.backend.guardianStatus() }.onSuccess { st = it; app.guardian.value = it }.onFailure { app.fail(it.message) } }
    LaunchedEffect(Unit) { reload() }
    // While an incident is open and this screen is showing, keep the location fresh (every 30 s).
    val openId = st?.openIncident?.id
    LaunchedEffect(openId) {
        while (openId != null) {
            delay(30_000)
            runCatching { currentFix(ctx, 8_000) }.getOrNull()?.let { f -> runCatching { app.backend.guardianUpdate(openId, f.lat, f.lng, f.accuracyM) } }
        }
    }
    val numbers = st?.emergencyNumbers.orEmpty()
    val callFirst = numbers.firstOrNull()?.let { "${it.label} ${it.number}" } ?: "emergency services"

    fun send(kind: String, silent: Boolean) {
        sending = if (silent) "silent" else kind
        locator.locate { fix, _ ->
            scope.launch {
                runCatching { app.backend.guardianSos(fix?.lat, fix?.lng, fix?.accuracyM, kind, silent) }.onSuccess { r ->
                    if (silent) haptic.performHapticFeedback(HapticFeedbackType.LongPress) // nothing on screen by design
                    else if (r != null) {
                        if (kind == "share") ctx.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain")
                            .putExtra(Intent.EXTRA_TEXT, "My live location on SeloNaChipa: ${r.shareUrl}"), "Share my live location"))
                        else app.ok(if (r.contactsNotified > 0) "SOS sent · ${r.contactsNotified} contact${if (r.contactsNotified == 1) "" else "s"} told" else "SOS sent to the SeloNaChipa safety team")
                        reload()
                    }
                }.onFailure { app.fail((it.message ?: "Couldn't send.") + " If you're in danger call $callFirst now.") }
                sending = null
            }
        }
    }

    verifying?.let { c -> VerifyContactDialog(c, onDone = { verifying = null; scope.launch { reload() } }); }
    if (adding) AddContactDialog(onDone = { id -> adding = false; scope.launch { reload(); st?.contacts?.firstOrNull { it.id == id }?.let { verifying = it } } })
    if (pinSheet) DistressPinDialog(st?.hasDistressPin == true) { pinSheet = false; scope.launch { reload() } }

    Column(Modifier.fillMaxSize().background(Selo.Surface)) {
        SeloHeader("Guardian · Safety", "SOS, live location and trusted contacts", onBack = onBack)
        Column(Modifier.verticalScrollable().padding(14.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            val s = st
            if (s == null) { Box(Modifier.fillMaxWidth().padding(40.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = Selo.Red) }; return@Column }
            if (!s.on) {
                NoteBox("Guardian isn't switched on in your country yet. In an emergency call the numbers below.", Tone.WARN, Icons.Outlined.Info)
                EmergencyNumbersRow(numbers); return@Column
            }
            val open = s.openIncident
            Column(Modifier.fillMaxWidth().background(if (open != null) Selo.Red else Color.White, RoundedCornerShape(18.dp)).padding(16.dp),
                horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (open == null) {
                    Box(Modifier.size(140.dp).clip(CircleShape).background(Selo.Red).border(8.dp, Selo.RedTint, CircleShape)
                        .pointerInput(Unit) { detectTapGestures(onLongPress = { haptic.performHapticFeedback(HapticFeedbackType.LongPress); send("sos", false) },
                            onTap = { app.toast.value = "Press and hold for 1 second to send SOS" }) }, contentAlignment = Alignment.Center) {
                        if (sending == "sos") CircularProgressIndicator(color = Color.White)
                        else Column(horizontalAlignment = Alignment.CenterHorizontally) {
                            Text("SOS", color = Color.White, fontSize = 38.sp, fontWeight = FontWeight.Black)
                            Text("hold", color = Color.White.copy(.85f), fontSize = 12.sp)
                        }
                    }
                    Text("Press and hold to send SOS", fontWeight = FontWeight.ExtraBold, fontSize = 17.sp)
                    Text(if (s.contacts.any { it.verified }) "Your verified contacts get an SMS with a live-location link, and the SeloNaChipa safety team is alerted."
                        else "The SeloNaChipa safety team is alerted with your live location. Add a trusted contact so they're told too.",
                        color = Selo.Mute, fontSize = 13.sp, textAlign = TextAlign.Center)
                    OutlineButton(if (sending == "share") "Sharing…" else "Share my live location") { if (sending == null) send("share", false) }
                    if (s.silentSos) TextButton({ if (sending == null) send("sos", true) }) { Text("Silent alert", color = Selo.Mute, fontSize = 12.sp) }
                } else {
                    Icon(Icons.Outlined.Sos, null, tint = Color.White, modifier = Modifier.size(40.dp))
                    Text(if (open.kind == "share") "You're sharing your live location" else "SOS active · help is being told", color = Color.White, fontWeight = FontWeight.ExtraBold, fontSize = 17.sp)
                    Text("Your location keeps updating while this is open.", color = Color.White.copy(.9f), fontSize = 13.sp, textAlign = TextAlign.Center)
                    EmergencyNumbersRow(numbers, light = true)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button({ ctx.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, "My live location on SeloNaChipa: ${open.shareUrl}"), "Share link")) },
                            colors = ButtonDefaults.buttonColors(containerColor = Color.White)) { Text("Share link", color = Selo.Red, fontWeight = FontWeight.Bold) }
                        Button({ scope.launch { app.attempt("Marked safe. Your contacts have been told.") { app.backend.guardianUpdate(open.id, safe = true) }; reload() } },
                            colors = ButtonDefaults.buttonColors(containerColor = Selo.GreenDark)) { Text("I'm safe", fontWeight = FontWeight.Bold) }
                    }
                }
            }
            if (open == null && numbers.isNotEmpty()) { SectionLabel("Emergency numbers"); EmergencyNumbersRow(numbers) }

            SectionLabel("Trusted contacts (${s.contacts.size}/${s.maxContacts})")
            SeloCard {
                if (s.contacts.isEmpty()) Sub("Add up to ${s.maxContacts} people we text when you press SOS. Each one confirms with a code we send them by SMS.")
                s.contacts.forEachIndexed { i, c ->
                    if (i > 0) HorizontalDivider(color = Selo.Line)
                    Row(Modifier.fillMaxWidth().padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Outlined.ContactPhone, null, tint = if (c.verified) Selo.GreenDark else Selo.Mute)
                        Column(Modifier.weight(1f).padding(start = 10.dp)) {
                            Text(c.name, fontWeight = FontWeight.Bold)
                            Text("${c.relation.replaceFirstChar { it.uppercase() }} · ${c.phone}", color = Selo.Mute, fontSize = 12.sp)
                        }
                        if (c.verified) StatusChip("Verified", Tone.OK)
                        else TextButton({ verifying = c }) { Text("Verify", color = Selo.Red, fontWeight = FontWeight.Bold) }
                        IconButton({ scope.launch { app.attempt("Contact removed") { app.backend.guardianRemoveContact(c.id) }; reload() } }) {
                            Icon(Icons.Outlined.DeleteOutline, "Remove", tint = Selo.Mute) }
                    }
                }
                if (s.contacts.size < s.maxContacts) { Spacer(Modifier.height(6.dp)); OutlineButton("Add a trusted contact") { adding = true } }
            }

            SectionLabel("Discreet options")
            SeloCard {
                SwitchRow("Silent alert", s.silentSos, { on -> scope.launch { app.attempt(null) { app.backend.guardianSettings(silentSos = on) }; reload() } },
                    "Shows a small \"Silent alert\" link here. It alerts the safety team and your contacts without anything changing on screen.")
                HorizontalDivider(color = Selo.Line)
                Row(Modifier.fillMaxWidth().padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("Distress PIN", fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
                        Text(if (s.hasDistressPin) "Set. Logging in with it opens the app normally and quietly raises an alert."
                            else "A second PIN for when someone forces you to log in. The app opens as normal; the safety team is alerted quietly.",
                            color = Selo.Mute, fontSize = 12.sp)
                    }
                    TextButton({ pinSheet = true }) { Text(if (s.hasDistressPin) "Change" else "Set up", color = Selo.Red, fontWeight = FontWeight.Bold) }
                }
            }
            Sub("Guardian helps people reach you faster. It does not replace the police or an ambulance: in danger, call $callFirst.")
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun AddContactDialog(onDone: (String?) -> Unit) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    var name by remember { mutableStateOf("") }
    var phone by remember { mutableStateOf("") }
    var relation by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var err by remember { mutableStateOf<String?>(null) }
    AlertDialog(onDismissRequest = { onDone(null) }, title = { Text("Add a trusted contact") }, text = {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            SeloField("Their name", name, { name = it })
            SeloField("Their mobile number", phone, { phone = it }, keyboard = KeyboardType.Phone)
            Text("How do you know them?", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                GUARDIAN_RELATIONS.forEach { r -> SeloChip(r.replaceFirstChar { it.uppercase() }, relation == r) { relation = r } }
            }
            Sub("We text them a 6-digit code. They're only told about an SOS once you've entered that code here.")
            ErrorText(err)
        }
    }, confirmButton = {
        TextButton({ busy = true; err = null
            scope.launch { runCatching { app.backend.guardianAddContact(name.trim(), phone.trim(), relation.ifBlank { "other" }) }
                .onSuccess { app.ok("Code sent to $name"); onDone(it) }.onFailure { err = it.message }; busy = false } },
            enabled = !busy && name.isNotBlank() && phone.length >= 7) { Text(if (busy) "Sending…" else "Send code", color = Selo.Red, fontWeight = FontWeight.Bold) }
    }, dismissButton = { TextButton({ onDone(null) }) { Text("Cancel") } })
}

@Composable
private fun VerifyContactDialog(c: GuardianContact, onDone: () -> Unit) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    var code by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var err by remember { mutableStateOf<String?>(null) }
    AlertDialog(onDismissRequest = onDone, title = { Text("Verify ${c.name}") }, text = {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Sub("Ask ${c.name} for the 6-digit code we texted to ${c.phone}. It works for 15 minutes.")
            PinInput(code, { code = it }, length = 6, reveal = true, error = err != null)
            ErrorText(err)
            TextButton({ scope.launch { app.attempt("New code sent") { app.backend.guardianResendCode(c.id) } } }) { Text("Send a new code", color = Selo.Red) }
        }
    }, confirmButton = {
        TextButton({ busy = true; err = null
            scope.launch { runCatching { app.backend.guardianVerifyContact(c.id, code) }.onSuccess { r ->
                if (r.verified) { app.ok("${c.name} is verified"); onDone() }
                else err = "That code doesn't match." + (r.attemptsLeft?.let { " $it attempt${if (it == 1) "" else "s"} left." } ?: "")
            }.onFailure { err = it.message }; busy = false } }, enabled = !busy && code.length == 6) { Text("Verify", color = Selo.Red, fontWeight = FontWeight.Bold) }
    }, dismissButton = { TextButton(onDone) { Text("Later") } })
}

@Composable
private fun DistressPinDialog(has: Boolean, onDone: () -> Unit) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    var current by remember { mutableStateOf("") }
    var pin by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var err by remember { mutableStateOf<String?>(null) }
    AlertDialog(onDismissRequest = onDone, title = { Text(if (has) "Change distress PIN" else "Set a distress PIN") }, text = {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text("Your current login PIN", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
            PinInput(current, { current = it }, length = 5)
            Text("Distress PIN (4–6 digits)", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
            androidx.compose.foundation.text.BasicTextField(pin, { v -> pin = v.filter { it.isDigit() }.take(6) },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword), singleLine = true,
                textStyle = androidx.compose.ui.text.TextStyle(fontSize = 22.sp, letterSpacing = 6.sp),
                modifier = Modifier.fillMaxWidth().background(Color.White, RoundedCornerShape(10.dp)).border(2.dp, Selo.Red, RoundedCornerShape(10.dp)).padding(12.dp))
            Sub("It must differ from your login PIN in at least 2 digits. Type it on the login screen if someone forces you to log in: the app opens normally and the safety team is alerted quietly with your location.")
            ErrorText(err)
            if (has) TextButton({ busy = true; scope.launch { runCatching { app.backend.guardianSettings(currentPin = current, clearDistressPin = true) }
                .onSuccess { app.ok("Distress PIN removed"); onDone() }.onFailure { err = it.message }; busy = false } }, enabled = current.length == 5 && !busy) {
                Text("Remove distress PIN", color = Selo.Mute) }
        }
    }, confirmButton = {
        TextButton({ busy = true; err = null
            scope.launch { runCatching { app.backend.guardianSettings(currentPin = current, distressPin = pin) }
                .onSuccess { app.ok("Distress PIN saved"); onDone() }.onFailure { err = it.message }; busy = false } },
            enabled = !busy && current.length == 5 && pin.length in 4..6) { Text("Save", color = Selo.Red, fontWeight = FontWeight.Bold) }
    }, dismissButton = { TextButton(onDone) { Text("Cancel") } })
}
