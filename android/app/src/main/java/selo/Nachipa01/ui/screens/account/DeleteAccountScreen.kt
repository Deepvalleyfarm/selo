package selo.Nachipa01.ui.screens.account

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role as SemanticsRole
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import selo.Nachipa01.data.model.*
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.components.*
import selo.Nachipa01.ui.theme.Selo
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

private fun kwacha(ngwee: Long) = "K ${String.format(Locale.US, "%,.2f", ngwee / 100.0)}"

/** Settings → Delete account: what happens, what is in the way, then the PIN and one last question. */
@Composable
fun DeleteAccountScreen(onBack: () -> Unit) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    var check by remember { mutableStateOf<DeletionCheck?>(null) }
    var err by remember { mutableStateOf<String?>(null) }; var busy by remember { mutableStateOf(false) }
    var pin by remember { mutableStateOf("") }; var ask by remember { mutableStateOf(false) }; var acceptBalance by remember { mutableStateOf(false) }
    var reload by remember { mutableIntStateOf(0) }
    LaunchedEffect(reload) { err = null; runCatching { app.backend.deletionCheck() }.onSuccess { check = it }.onFailure { err = it.message ?: "Couldn't check your account. Try again." } }

    fun delete() {
        busy = true; err = null
        scope.launch {
            runCatching { app.backend.deleteAccount(pin, acceptBalance) }.onSuccess { r ->
                when (r) {
                    DeletionResult.Deleted -> { app.accountDeleted(); return@launch }
                    is DeletionResult.Blocked -> check = check?.copy(blockers = r.blockers)
                    is DeletionResult.SmallBalance -> { check = check?.copy(smallBalance = true, balanceNgwee = r.balanceNgwee); acceptBalance = false }
                }
            }.onFailure { err = it.message; pin = "" }
            busy = false
        }
    }

    Column(Modifier.fillMaxSize()) {
        SeloHeader("Delete account", onBack = onBack)
        FormColumn {
            val c = check
            if (c == null) {
                if (err == null) Box(Modifier.fillMaxWidth().padding(32.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = Selo.Red) }
                else { ErrorText(err); OutlineButton("Try again") { reload++ } }
                return@FormColumn
            }
            c.scheduledForMs?.let { at ->
                NoteBox("This account will be deleted on ${SimpleDateFormat("d MMMM yyyy", Locale.UK).format(Date(at))}. Someone asked for it on our website with your phone number.", Tone.WARN, Icons.Outlined.WarningAmber)
                PrimaryButton("Keep my account", loading = busy) {
                    busy = true
                    scope.launch { runCatching { app.backend.cancelDeletion() }.onSuccess { app.info("Your account is kept."); onBack() }.onFailure { err = it.message }; busy = false }
                }
            }
            SeloCard {
                Text("Deleted straight away", fontWeight = FontWeight.Bold)
                Line("Your sign-in, profile, saved items, contacts and location history")
                if (app.session.value?.role == Role.SELLER) Line("Your shop, listings, photos and videos, and any paid boosts")
                if (c.creditsNgwee > 0) Line("${kwacha(c.creditsNgwee)} in Growth credits")
                Spacer(Modifier.height(10.dp))
                Text("Kept for a time", fontWeight = FontWeight.Bold)
                Line("A copy of your account details and ID documents, for ${if (c.retainDays == 365) "1 year" else "${c.retainDays} days"}")
                Line("Orders, payments and tax records, for up to 10 years as the law requires")
                TextButton(onClick = { app.navRequest.value = "legal/privacy" }, contentPadding = PaddingValues(0.dp)) { Text("Privacy Policy", color = Selo.Red, fontWeight = FontWeight.Bold) }
            }
            if (c.blockers.isNotEmpty()) {
                SeloCard {
                    Text("Finish these first", fontWeight = FontWeight.Bold)
                    c.blockers.forEach { b ->
                        Spacer(Modifier.height(8.dp))
                        Text(b.title + if (b.count > 1) " (${b.count})" else "", fontWeight = FontWeight.SemiBold)
                        Text(b.detail, color = Selo.Mute, fontSize = 13.sp)
                    }
                }
                OutlineButton("Check again") { check = null; reload++ }
                OutlineButton("Contact support") { app.navRequest.value = "account?r=support" }
                return@FormColumn
            }
            if (c.smallBalance) {
                NoteBox("${kwacha(c.balanceNgwee)} is left in your wallet. It is too little to withdraw. Contact support if you want it paid out first.", Tone.WARN, Icons.Outlined.Info)
                Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).toggleable(acceptBalance, role = SemanticsRole.Checkbox) { acceptBalance = it }, verticalAlignment = Alignment.CenterVertically) {
                    Checkbox(acceptBalance, null, colors = CheckboxDefaults.colors(checkedColor = Selo.Red)); Spacer(Modifier.width(10.dp))
                    Text("Delete my account without paying out this balance")
                }
            }
            Text("Enter your PIN", fontWeight = FontWeight.Bold)
            PinInput(pin, { pin = it; err = null })
            ErrorText(err)
            PrimaryButton("Delete my account", loading = busy, enabled = pin.length == 5 && (!c.smallBalance || acceptBalance),
                whyDisabled = if (pin.length < 5) "Enter your 5-digit PIN." else "Tick the box about your wallet balance first.") { ask = true }
        }
    }
    if (ask) AlertDialog(onDismissRequest = { ask = false }, containerColor = androidx.compose.ui.graphics.Color.White,
        title = { Text("Delete your account?") }, text = { Text("This can't be undone.") },
        confirmButton = { TextButton(onClick = { ask = false; delete() }) { Text("Delete account", color = Selo.Red, fontWeight = FontWeight.Bold) } },
        dismissButton = { TextButton(onClick = { ask = false }) { Text("Keep my account", color = Selo.Ink) } })
}

@Composable
private fun Line(text: String) = Row(Modifier.padding(top = 4.dp)) { Text("•  ", color = Selo.Mute); Text(text, fontSize = 14.sp) }
