package selo.Nachipa01.ui.screens.agent

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import selo.Nachipa01.data.model.Role
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.components.*
import selo.Nachipa01.ui.screens.auto.l
import selo.Nachipa01.ui.screens.auto.m
import selo.Nachipa01.ui.screens.auto.money
import selo.Nachipa01.ui.screens.auto.n
import selo.Nachipa01.ui.screens.auto.s
import selo.Nachipa01.ui.screens.auto.whenText
import selo.Nachipa01.ui.theme.Selo

/**
 * Seller–agent agency (server: agency/engine.ts).
 * Buyers always pay the seller; an agent never receives purchase money. When a sale is delivered and the seller is credited,
 * the agent's commission is set aside from the seller's proceeds, SeloNaChipa's platform fee is taken from the commission,
 * and the net is credited to the agent's ledger. Credited is not paid: it's paid when withdrawn to mobile money.
 */
@Composable
fun AgencyScreen(startOnSales: Boolean, onBack: () -> Unit) {
    val app = LocalAppState.current
    val agent = app.session.value?.role == Role.AGENT
    var tab by remember { mutableIntStateOf(if (startOnSales) 1 else 0) }
    Column(Modifier.fillMaxSize().background(Selo.Surface)) {
        SeloHeader("Agency", if (agent) "Agreements with sellers · your commissions" else "Agents who sell for you", onBack = onBack)
        Row(Modifier.fillMaxWidth().background(Selo.Red)) { PillTabs(listOf("Agreements", if (agent) "My sales" else "Agent sales"), tab) { tab = it } }
        if (tab == 0) Agreements(agent) else if (agent) MySales() else SellerSales()
    }
}

private fun terms(a: Map<String, Any?>) = if (a["type"] == "FIXED") "${money(a["fixedMinor"], a["currency"])} per sale" else "${a["pct"].s().removeSuffix(".0")}% of the sale"
private fun agreementTone(s: String) = when (s) { "ACTIVE" -> Tone.OK; "PROPOSED" -> Tone.WARN; else -> Tone.GREY }
private val AGREEMENT_LABEL = mapOf("ACTIVE" to "Active", "PROPOSED" to "Waiting for an answer", "DECLINED" to "Declined", "TERMINATED" to "Ended", "WITHDRAWN" to "Withdrawn")

@Composable
private fun Agreements(agent: Boolean) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    var reload by remember { mutableIntStateOf(0) }
    var list by remember { mutableStateOf<List<Map<String, Any?>>?>(null) }
    var err by remember { mutableStateOf<String?>(null) }
    var proposing by remember { mutableStateOf(false) }
    var ending by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(reload) { runCatching { app.backend.agency("agency_agreements")["agreements"].l() }.onSuccess { list = it; err = null }.onFailure { err = it.message } }
    fun act(name: String, data: Map<String, Any?>, ok: String) = scope.launch {
        runCatching { app.backend.agency(name, data) }.onSuccess { app.ok(ok); reload++ }.onFailure { app.fail(it.message ?: "Something went wrong.") }
    }
    FormColumn(Modifier.verticalScroll(rememberScrollState())) {
        NoteBox(if (agent) "Buyers always pay the seller, never you. When a sale you made is delivered, your commission is credited to your Selo Ledger, after SeloNaChipa's platform fee on the commission."
            else "Buyers always pay you. When an agent's sale is delivered, the agreed commission is set aside from that sale's proceeds and credited to the agent. Agents can't see your balance or bank details.", Tone.INFO, Icons.Outlined.Info)
        if (proposing) ProposeForm(agent, onCancel = { proposing = false }) { data -> proposing = false; act("agency_agreementPropose", data, "Proposal sent. It starts once they accept.") }
        else PrimaryButton(if (agent) "Propose an agreement to a seller" else "Propose an agreement to an agent") { proposing = true }
        when {
            err != null -> NoteBox(err!!, Tone.BRAND)
            list == null -> Box(Modifier.fillMaxWidth().padding(24.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = Selo.Red) }
            list!!.isEmpty() -> Sub(if (agent) "No agreements yet. You can list for a seller once they've accepted an agreement." else "No agreements yet.")
        }
        list.orEmpty().forEach { a ->
            val st = a["status"].s()
            SeloCard {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) { Text(a["counterparty"].s().ifBlank { "—" }, fontWeight = FontWeight.ExtraBold); Text(terms(a), color = Selo.Mute, fontSize = 13.sp) }
                    StatusChip(AGREEMENT_LABEL[st] ?: st, agreementTone(st))
                }
                KvRow("Started", whenText(a["startAtMs"]))
                if (a["endAtMs"] != null) KvRow("Ends", whenText(a["endAtMs"]))
                KvRow("If the buyer is refunded", if (a["reverseOnRefund"] == true) "Commission reversed" else "Commission kept")
                a["notes"]?.let { Sub(it.s()) }
                if (a["termsValid"] == false) NoteBox("These terms aren't valid, so sales under them earn no commission.", Tone.WARN)
                val id = a["id"].s()
                if (st == "PROPOSED" && a["proposedByMe"] != true) Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    PrimaryButton("Accept", Modifier.weight(1f)) { act("agency_agreementRespond", mapOf("agreementId" to id, "accept" to true), "Agreement active.") }
                    OutlineButton("Decline", Modifier.weight(1f)) { act("agency_agreementRespond", mapOf("agreementId" to id, "accept" to false), "Declined.") }
                }
                if (st == "ACTIVE" || st == "PROPOSED") {
                    if (ending == id) {
                        var reason by remember { mutableStateOf("") }
                        SeloField("Reason for ending", reason, { reason = it })
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            PrimaryButton("End agreement", Modifier.weight(1f), enabled = reason.trim().length >= 3) { ending = null; act("agency_agreementTerminate", mapOf("agreementId" to id, "reason" to reason.trim()), "Agreement ended. Sales already made keep their terms.") }
                            OutlineButton("Keep it", Modifier.weight(1f)) { ending = null }
                        }
                    } else OutlineButton(if (st == "PROPOSED" && a["proposedByMe"] == true) "Withdraw proposal" else "End agreement") { ending = id }
                }
            }
        }
        Spacer(Modifier.height(24.dp))
    }
}

@Composable
private fun ProposeForm(agent: Boolean, onCancel: () -> Unit, onSend: (Map<String, Any?>) -> Unit) {
    var phone by remember { mutableStateOf("") }
    var fixed by remember { mutableStateOf(false) }
    var value by remember { mutableStateOf("") }
    var notes by remember { mutableStateOf("") }
    val v = value.toDoubleOrNull()
    val ok = phone.filter { it.isDigit() }.length >= 9 && v != null && v > 0 && (fixed || v <= 50)
    SeloCard {
        H("New agreement")
        SeloField(if (agent) "Seller's phone number" else "Agent's phone number", phone, { phone = it }, keyboard = KeyboardType.Phone, placeholder = "097 123 4567")
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            SeloChip("Percentage", !fixed) { fixed = false }; SeloChip("Fixed amount", fixed) { fixed = true }
        }
        SeloField(if (fixed) "Commission per sale (K)" else "Commission (% of the sale, up to 50%)", value, { value = it }, keyboard = KeyboardType.Decimal)
        SeloField("Notes (optional)", notes, { notes = it }, singleLine = false)
        Sub("Commission is earned only when the sale is delivered and the seller is paid. SeloNaChipa's platform fee is taken from the commission, never from the buyer or the purchase.")
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            PrimaryButton("Send proposal", Modifier.weight(1f), enabled = ok) {
                onSend(buildMap {
                    put("counterpartyMsisdn", phone.trim()); put("type", if (fixed) "FIXED" else "PERCENT")
                    if (fixed) put("fixedMinor", Math.round(v!! * 100)) else put("pct", v)
                    if (notes.isNotBlank()) put("notes", notes.trim())
                })
            }
            OutlineButton("Cancel", Modifier.weight(1f), onClick = onCancel)
        }
    }
}

private fun saleTone(s: String) = when (s) { "PAID", "CREDITED" -> Tone.OK; "DISPUTED", "FAILED" -> Tone.WARN; "REVERSED", "CANCELLED" -> Tone.GREY; else -> Tone.FUND }

@Composable
private fun MySales() {
    val app = LocalAppState.current
    var d by remember { mutableStateOf<Map<String, Any?>?>(null) }
    var err by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(Unit) { runCatching { app.backend.agency("agency_mySales").m() }.onSuccess { d = it }.onFailure { err = it.message } }
    FormColumn(Modifier.verticalScroll(rememberScrollState())) {
        H("My Sales & Transactions")
        val x = d
        if (x == null) { if (err != null) NoteBox(err!!, Tone.BRAND) else Box(Modifier.fillMaxWidth().padding(24.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = Selo.Red) }; return@FormColumn }
        val t = x["totals"].m()
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            StatCard(money(t["netEarnedMinor"]), "Net commission credited", Modifier.weight(1f), valueColor = Selo.Ink)
            StatCard(money(t["paidOutMinor"]), "Paid to your mobile money", Modifier.weight(1f), valueColor = Selo.Ink)
        }
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            StatCard(money(t["pendingGrossMinor"]), "Pending (not yet earned)", Modifier.weight(1f), valueColor = Selo.Mute)
            StatCard(money(t["platformFeeMinor"]), "SeloNaChipa platform fee", Modifier.weight(1f), valueColor = Selo.Mute)
        }
        NoteBox("Credited means it's in your Selo Ledger; it's paid once you withdraw it. Purchase money goes to the seller, never to you.", Tone.INFO)
        val sales = x["sales"].l()
        if (sales.isEmpty()) Sub("No sales yet. Sales appear here when a buyer pays for a listing you made for a seller.")
        sales.forEach { r -> SaleCard(r, seller = false) }
        Spacer(Modifier.height(24.dp))
    }
}

@Composable
private fun SellerSales() {
    val app = LocalAppState.current
    var rows by remember { mutableStateOf<List<Map<String, Any?>>?>(null) }
    var err by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(Unit) { runCatching { app.backend.agency("agency_sellerSales")["sales"].l() }.onSuccess { rows = it }.onFailure { err = it.message } }
    FormColumn(Modifier.verticalScroll(rememberScrollState())) {
        H("Sales made by your agents")
        Sub("Each buyer paid you. The commission set aside is what the agent earns under your agreement; check it against your ledger.")
        when {
            err != null -> NoteBox(err!!, Tone.BRAND)
            rows == null -> Box(Modifier.fillMaxWidth().padding(24.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = Selo.Red) }
            rows!!.isEmpty() -> Sub("No agent sales yet.")
        }
        rows.orEmpty().forEach { r -> SaleCard(r, seller = true) }
        Spacer(Modifier.height(24.dp))
    }
}

@Composable
private fun SaleCard(r: Map<String, Any?>, seller: Boolean) {
    val cur = r["currency"]
    var open by remember { mutableStateOf(false) }
    SeloCard {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(r["product"].s().ifBlank { "Sale" }, fontWeight = FontWeight.ExtraBold, maxLines = 2)
                Text("${if (seller) r["agentName"].s() else r["sellerName"].s()} · ${whenText(r["dateMs"])}", color = Selo.Mute, fontSize = 12.sp)
            }
            StatusChip(r["statusLabel"].s(), saleTone(r["status"].s()))
        }
        KvRow("Purchase", money(r["purchaseMinor"], cur))
        if (seller) {
            r["sellerProceedsMinor"]?.let { KvRow("Your proceeds", money(it, cur)) }
            KvRow("Commission set aside", money(r["commissionSetAsideMinor"], cur))
        }
        KvRow("Commission (${r["rate"].s()})", money(r["grossCommissionMinor"], cur))
        if (!seller) {
            KvRow("SeloNaChipa fee${r["platformFeeRate"]?.let { " ($it)" } ?: ""}", "− " + money(r["platformFeeMinor"], cur), valueColor = Selo.Mute)
            KvRow("Net to you", money(r["netCommissionMinor"], cur), strong = true)
        }
        r["note"]?.let { Sub(it.s()) }
        if (open) {
            KvRow("Transaction", r["transactionRef"].s(), mono = true)
            r["buyerRef"]?.let { KvRow("Buyer", it.s(), mono = true) }
            r["agreementRef"]?.let { KvRow("Agreement", it.s(), mono = true) }
            if (seller) {
                KvRow("Delivery", money(r["deliveryMinor"], cur)); KvRow("Taxes", money(r["taxesMinor"], cur))
                KvRow("Escrow", r["escrowStatus"].s().ifBlank { "—" }); KvRow("Payment", r["paymentMethod"].s())
            }
            KvRow("Settlement", r["settlementRef"]?.s() ?: "Not yet settled", mono = r["settlementRef"] != null)
        }
        Text(if (open) "Less" else "Details", color = Selo.Red, fontWeight = FontWeight.Bold, fontSize = 13.sp,
            modifier = Modifier.padding(top = 4.dp).clickable { open = !open })
    }
}
