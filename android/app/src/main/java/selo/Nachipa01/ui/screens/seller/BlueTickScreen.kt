package selo.Nachipa01.ui.screens.seller

import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Verified
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import selo.Nachipa01.data.model.BlueTickApplication
import selo.Nachipa01.data.model.BlueTickDraft
import selo.Nachipa01.data.model.BlueTickInfo
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.components.*
import selo.Nachipa01.ui.payments.PaymentMethodPicker
import selo.Nachipa01.ui.payments.rememberPaymentChoice
import selo.Nachipa01.ui.theme.Selo
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

private val TICK_BLUE = Color(0xFF1D9BF0)
private fun day(ms: Long) = SimpleDateFormat("d MMM yyyy", Locale.UK).format(Date(ms))

/**
 * Blue tick: the seller applies with enhanced KYC, pays the non-refundable annual fee, and the back office vets it in
 * 1–7 days. The tick switches on only after approval.
 */
@Composable
fun BlueTickScreen(onBack: () -> Unit) {
    val app = LocalAppState.current
    var info by remember { mutableStateOf<BlueTickInfo?>(null) }
    var err by remember { mutableStateOf<String?>(null) }
    var reload by remember { mutableIntStateOf(0) }
    LaunchedEffect(reload) { runCatching { app.backend.blueTick() }.onSuccess { info = it; err = null }.onFailure { err = it.message } }
    Column(Modifier.fillMaxSize().background(Selo.Surface)) {
        SeloHeader("Blue tick", if (app.session.value?.role == selo.Nachipa01.data.model.Role.AGENT) "Verified agent badge" else "Verified seller badge", onBack = onBack)
        val x = info
        if (x == null) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { if (err != null) NoteBox(err!!, Tone.BRAND) else CircularProgressIndicator(color = Selo.Red) }
            return@Column
        }
        FormColumn() {
            TickCard(x)
            when {
                !x.open -> NoteBox("The paid blue tick isn't open in your country yet. We'll notify you when you can apply.", Tone.INFO)
                x.app?.status == "IN_REVIEW" -> NoteBox("Paid · being vetted. This takes ${x.reviewText}${x.app.reviewDueByMs?.let { ", by ${day(it)} at the latest" } ?: ""}. Your tick switches on once approved.", Tone.WARN, Icons.Outlined.HourglassTop)
                x.app?.status == "PAYMENT_PENDING" -> {
                    NoteBox("Approve the ${x.feeText ?: ""} payment prompt on your phone. Vetting starts once it's paid.", Tone.WARN)
                    OutlineButton("I've approved it · refresh") { reload++ }
                }
                !x.canEdit -> x.whyNot?.let { NoteBox(it, Tone.INFO) }
                else -> ApplyForm(x) { reload++ }
            }
            Spacer(Modifier.height(24.dp))
        }
    }
}

@Composable
private fun TickCard(x: BlueTickInfo) {
    SeloCard {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(if (x.tickOn) Icons.Filled.Verified else Icons.Outlined.Verified, null, tint = if (x.tickOn) TICK_BLUE else Selo.Mute, modifier = Modifier.size(34.dp))
            Column(Modifier.padding(start = 12.dp).weight(1f)) {
                Text(when {
                    x.tickOn && x.legacy -> "Verified with NRC and TPIN"
                    x.tickOn -> "Blue tick active"
                    x.tickState == "EXPIRED" -> "Blue tick expired"
                    else -> "No blue tick yet"
                }, fontWeight = FontWeight.ExtraBold, fontSize = 17.sp)
                Text(when {
                    x.tickOn && !x.legacy && x.tickUntilMs != null -> "Until ${day(x.tickUntilMs)} · ${x.daysLeft} days left"
                    x.legacy && x.open -> "Apply for the paid blue tick to keep it."
                    else -> x.app?.statusLabel ?: "Apply below"
                }, color = Selo.Mute, fontSize = 13.sp)
            }
        }
        if (x.benefits.isNotEmpty()) {
            HorizontalDivider(color = Selo.Line, modifier = Modifier.padding(vertical = 10.dp))
            x.benefits.forEach { Row(Modifier.padding(vertical = 2.dp)) { Icon(Icons.Outlined.CheckCircle, null, tint = Selo.Green, modifier = Modifier.size(16.dp)); Text("  $it", fontSize = 13.sp) } }
        }
        if (x.open && x.feeText != null) {
            HorizontalDivider(color = Selo.Line, modifier = Modifier.padding(vertical = 10.dp))
            KvRow("Annual fee", x.feeText, strong = true, valueColor = Selo.Red)
            KvRow("Valid for", "${x.validityDays} days from approval")
            KvRow("Vetting", x.reviewText)
            Sub(x.nonRefundable)
        }
    }
    x.app?.reason?.takeIf { x.app.status in listOf("INFO_REQUIRED", "REJECTED", "REVOKED") }?.let {
        NoteBox((if (x.app.status == "INFO_REQUIRED") "More information needed: " else "Not approved: ") + it, if (x.app.status == "INFO_REQUIRED") Tone.WARN else Tone.BRAND)
    }
    x.app?.paymentFailure?.takeIf { x.app.status == "PAYMENT_FAILED" }?.let { NoteBox("$it Nothing was charged. Try again below.", Tone.BRAND) }
}

private class DirectorRow(name: String, val hasId: Boolean) { var name by mutableStateOf(name); var idNumber by mutableStateOf(""); var photo by mutableStateOf<Uri?>(null) }

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ApplyForm(x: BlueTickInfo, done: () -> Unit) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    val a: BlueTickApplication? = x.app
    var entity by remember { mutableStateOf(a?.entity ?: "INDIVIDUAL") }
    var legalName by remember { mutableStateOf(a?.legalName ?: "") }
    var tradingName by remember { mutableStateOf(a?.tradingName ?: "") }
    var idType by remember { mutableStateOf(a?.idType ?: "NRC") }
    var idNumber by remember { mutableStateOf("") }
    var tpin by remember { mutableStateOf(a?.tpin ?: "") }
    var regNo by remember { mutableStateOf(a?.registrationNumber ?: "") }
    var address by remember { mutableStateOf(a?.physicalAddress ?: "") }
    var town by remember { mutableStateOf(a?.town ?: "") }
    var email by remember { mutableStateOf(a?.email ?: "") }
    var licenceNa by remember { mutableStateOf(a?.licenceNotApplicable ?: false) }
    var licenceType by remember { mutableStateOf(a?.licenceType ?: "") }
    val photos = remember { mutableStateMapOf<String, Uri>() }
    val directors = remember { mutableStateListOf<DirectorRow>().apply { addAll(a?.directors.orEmpty().map { DirectorRow(it.first, it.second) }) } }
    var busy by remember { mutableStateOf(false) }
    var progress by remember { mutableStateOf<String?>(null) }
    var missing by remember { mutableStateOf(a?.missing ?: emptyList()) }
    var accept by remember { mutableStateOf(false) }
    val choice = rememberPaymentChoice(app.session.value?.msisdn)
    val paid = a?.paid == true && a.status == "INFO_REQUIRED"

    H("1. About you", 16)
    SeloCard {
        Sub("Do you sell as an individual or a registered business?")
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            listOf("INDIVIDUAL" to "Individual / sole trader", "BUSINESS" to "Registered business").forEach { (k, l) -> FilterChip(entity == k, { entity = k }, { Text(l) }) }
        }
        SeloField(if (entity == "BUSINESS") "Registered business name" else "Full legal name (as on your ID)", legalName, { legalName = it })
        SeloField("Trading / shop name (optional)", tradingName, { tradingName = it })
        Sub("ID type")
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            listOf("NRC" to "NRC", "PASSPORT" to "Passport", "DRIVING_LICENCE" to "Driving licence").forEach { (k, l) -> FilterChip(idType == k, { idType = k }, { Text(l) }) }
        }
        SeloField(if (a?.idNumberMasked != null) "ID number (saved: ${a.idNumberMasked} · type again to change)" else "ID number", idNumber, { idNumber = it })
        SeloField("TPIN (optional)", tpin, { tpin = it }, keyboard = androidx.compose.ui.text.input.KeyboardType.Number)
        if (entity == "BUSINESS") SeloField("Business registration number (PACRA)", regNo, { regNo = it })
        SeloField("Physical address", address, { address = it }, singleLine = false)
        SeloField("Town", town, { town = it })
        SeloField("Email (optional)", email, { email = it }, keyboard = androidx.compose.ui.text.input.KeyboardType.Email)
    }

    H("2. Documents", 16)
    SeloCard {
        Sub("Clear photos, all four corners visible. Proof of address must be from the last 3 months (utility bill, lease or bank statement).")
        DocRow("Copy of your ID · front", "idFront", a, photos)
        DocRow("Copy of your ID · back (optional)", "idBack", a, photos)
        DocRow("Selfie holding your ID", "selfie", a, photos)
        DocRow("Proof of address", "proofOfAddress", a, photos)
        if (entity == "BUSINESS") DocRow("Certificate of registration", "registration", a, photos)
    }

    if (entity == "BUSINESS") {
        H("3. Directors", 16)
        SeloCard {
            Sub("Every director's full name and a copy of their ID.")
            directors.forEachIndexed { i, d ->
                Column(Modifier.fillMaxWidth().background(Selo.Surface, RoundedCornerShape(12.dp)).padding(10.dp)) {
                    SeloField("Director ${i + 1} · full name", d.name, { d.name = it })
                    SeloField("ID number", d.idNumber, { d.idNumber = it })
                    val pick = rememberPhotoSource("Director's ID") { d.photo = it }
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(if (d.photo != null) "ID photo added" else if (d.hasId) "ID uploaded" else "ID copy needed", Modifier.weight(1f), fontSize = 13.sp,
                            color = if (d.photo != null || d.hasId) Selo.Green else Selo.Red)
                        TextButton(pick) { Text(if (d.photo != null || d.hasId) "Replace" else "Add ID", color = Selo.Red) }
                        TextButton({ directors.removeAt(i) }) { Text("Remove", color = Selo.Mute) }
                    }
                }
                Spacer(Modifier.height(6.dp))
            }
            if (directors.size < 10) OutlineButton("Add a director") { directors.add(DirectorRow("", false)) }
        }
    }

    H("${if (entity == "BUSINESS") 4 else 3}. Business licence or certification", 16)
    SeloCard {
        CheckRow(licenceNa, { licenceNa = it }, "Not applicable to my business")
        if (!licenceNa) {
            SeloField("Licence or certificate (e.g. trading licence, ZABS, ZEMA)", licenceType, { licenceType = it })
            DocRow("Licence / certificate", "businessLicence", a, photos)
        }
    }

    if (missing.isNotEmpty()) NoteBox("Still needed: ${missing.joinToString(", ")}.", Tone.WARN)
    progress?.let { Sub(it) }

    fun draft() = BlueTickDraft(entity, legalName.trim(), tradingName.trim(), idType, idNumber.trim(), tpin.trim(), regNo.trim().takeIf { entity == "BUSINESS" } ?: "",
        address.trim(), town.trim(), email.trim(), licenceNa, licenceType.trim(), photos.toMap(),
        if (entity == "BUSINESS") directors.map { Triple(it.name.trim(), it.idNumber.trim(), it.photo) } else emptyList())

    OutlineButton("Save application") {
        if (busy) return@OutlineButton
        busy = true
        scope.launch {
            runCatching { app.backend.blueTickSave(draft()) { progress = it } }.onSuccess { missing = it; photos.clear(); app.ok("Saved"); done() }.onFailure { app.fail(it.message) }
            busy = false; progress = null
        }
    }

    H(if (paid) "Resubmit for vetting" else "Pay and submit", 16)
    SeloCard {
        if (paid) Sub("Your fee for this application is already paid. Resubmitting is free.")
        else {
            KvRow("Annual fee", x.feeText ?: "—", strong = true, valueColor = Selo.Red)
            PaymentMethodPicker(choice, "Pay with")
            CheckRow(accept, { accept = it }, "I understand: ${x.nonRefundable}")
        }
        PrimaryButton(if (paid) "Resubmit" else "Pay ${x.feeText ?: ""} and submit", enabled = !busy && (paid || (accept && choice.msisdn != null)), loading = busy,
            whyDisabled = if (!accept) "Tick the box to confirm the fee is non-refundable." else "Choose or enter a mobile money number.") {
            busy = true
            scope.launch {
                runCatching { app.backend.blueTickSave(draft()) { progress = it }; app.backend.blueTickSubmit(choice.msisdn, accept) }
                    .onSuccess { app.ok(it); done() }.onFailure { app.fail(it.message) }
                busy = false; progress = null
            }
        }
    }
}

@Composable
private fun DocRow(label: String, key: String, a: BlueTickApplication?, photos: MutableMap<String, Uri>) {
    val pick = rememberPhotoSource(label) { photos[key] = it }
    val onServer = a?.docs?.get(key) == true
    val local = photos[key] != null
    Row(Modifier.fillMaxWidth().padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(if (onServer || local) Icons.Outlined.CheckCircle else Icons.Outlined.Description, null, tint = if (onServer || local) Selo.Green else Selo.Mute, modifier = Modifier.size(20.dp))
        Column(Modifier.padding(start = 10.dp).weight(1f)) {
            Text(label, fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
            Text(if (local) "New photo · saved when you tap Save or Pay" else if (onServer) "Uploaded" else "Not added", color = Selo.Mute, fontSize = 12.sp)
        }
        TextButton(pick) { Text(if (onServer || local) "Replace" else "Add", color = Selo.Red, fontWeight = FontWeight.Bold) }
    }
}

/** Entry card to the blue tick (seller profile and agent home). */
@Composable
fun BlueTickEntryCard(agent: Boolean) = SeloCard { BlueTickEntryContent(agent) }

/** The blue tick status line and explanation, for use inside a card or an expanded settings section. */
@Composable
fun BlueTickEntryContent(agent: Boolean) {
    val app = LocalAppState.current
    var tick by remember { mutableStateOf<selo.Nachipa01.data.model.BlueTickInfo?>(null) }
    LaunchedEffect(Unit) { tick = runCatching { app.backend.blueTick() }.getOrNull() }
    Column(Modifier.fillMaxWidth().clickable { app.navRequest.value = "bluetick" }) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            val on = tick?.tickOn ?: false
            Icon(if (on) Icons.Filled.Verified else Icons.Outlined.Verified, null, tint = if (on) Color(0xFF1D9BF0) else Selo.Mute)
            Text("  " + when {
                tick == null -> "Blue tick"
                on && tick!!.legacy -> "Verified with NRC and TPIN"
                on -> "Blue tick active · ${tick!!.daysLeft} days left"
                tick!!.app?.status == "IN_REVIEW" -> "Blue tick · being vetted"
                tick!!.open -> "Get the blue tick · ${tick!!.feeText ?: ""} a year"
                else -> "Blue tick · coming soon"
            }, Modifier.weight(1f))
            Icon(Icons.Outlined.ChevronRight, null, tint = Selo.Mute)
        }
        Sub(if (agent) "Verified agents show a blue tick on every listing they post, and those listings rank higher in the feed and search. Paid yearly, vetted by our team in 1–7 days."
            else "Verified sellers show a blue tick in the feed, and their listings rank higher in the feed and search. Paid yearly, vetted by our team in 1–7 days.")
    }
}
