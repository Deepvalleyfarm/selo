package selo.Nachipa01.ui.screens.buyer

import android.app.Activity
import android.view.WindowManager
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import selo.Nachipa01.data.model.Order
import selo.Nachipa01.data.model.OrderState
import selo.Nachipa01.data.model.PayPlan
import selo.Nachipa01.domain.Fees
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.components.*
import selo.Nachipa01.ui.payments.*
import selo.Nachipa01.ui.theme.Selo
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Orders above the mobile money limit, and cars or property bought through the marketplace (functions/src/payments/
 * orderPlan.ts). The buyer pays in parts and everything stays in escrow until the total is reached; the server decides
 * each amount. Cars and property are handed over in person and released with the buyer's code.
 */

internal fun payBy(ms: Long): String = SimpleDateFormat("EEE d MMM, HH:mm", Locale.ENGLISH).format(Date(ms))

/** Paid, remaining, how far along: the same block for the buyer and the seller. */
@Composable
fun PayProgress(p: PayPlan) {
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        KvRow("Paid", "${Fees.formatK(p.receivedNgwee)} of ${Fees.formatK(p.totalNgwee)}", strong = true)
        LinearProgressIndicator(progress = { p.progress }, modifier = Modifier.fillMaxWidth().height(10.dp), color = Selo.Green, trackColor = Color(0xFFE5E5EA), drawStopIndicator = {})
        KvRow("Left to pay", Fees.formatK(p.remainingNgwee))
    }
}

/** Buyer: progress, the payment waiting on the phone or the next one, and cancelling for a full refund. */
@Composable
fun PayInPartsCard(o: Order) {
    val app = LocalAppState.current
    val p = o.payPlan ?: return
    val scope = rememberCoroutineScope()
    val choice = rememberPaymentChoice(app.session.value?.msisdn)
    var typed by remember(p.receivedNgwee) { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var cancelling by remember { mutableStateOf(false) }
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(Unit) { while (true) { delay(20_000); now = System.currentTimeMillis() } }
    val waiting = p.waiting(now)
    val amount = p.amountFor(typed)
    SeloCard {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text(if (p.receivedNgwee == 0L) "Pay for your order in parts" else "Finish paying for your order", fontWeight = FontWeight.ExtraBold, fontSize = 16.sp)
            PayProgress(p)
            if (p.status == "OVERDUE") NoteBox("The payment time has passed. Pay now or ask the seller for more time. Otherwise the order closes and all your money is refunded.", Tone.BRAND)
            else Sub("Pay the rest by ${payBy(p.deadlineMs)}. Your money is held in Selo Escrow. Nothing is sent or handed over until you've paid in full.")
            if (waiting) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp, color = Selo.Amber); Spacer(Modifier.width(10.dp))
                    Text("Approve ${Fees.formatK(p.pendingNgwee ?: 0)} on your phone", fontWeight = FontWeight.Bold)
                }
            } else {
                o.paymentFailure?.let { NoteBox(it, Tone.WARN) }
                PaymentMethodPicker(choice)
                SeloField("Pay a smaller amount (optional)", typed, { typed = it.filter { c -> c.isDigit() || c == '.' }.take(10) }, keyboard = KeyboardType.Decimal,
                    placeholder = "Up to ${Fees.formatK(p.nextNgwee)}", error = if (amount == null) "The smallest payment is ${Fees.formatK(minOf(p.minNgwee, p.remainingNgwee))}." else null)
                ErrorText(error)
                PrimaryButton("Pay ${Fees.formatK(amount ?: p.nextNgwee)}" + (choice.operator?.let { " with ${it.label}" } ?: ""), color = Selo.Green, loading = busy, enabled = choice.msisdn != null && amount != null) {
                    busy = true; error = null
                    scope.launch {
                        runCatching { app.backend.orderAction("pay", o.id, mapOf("walletMsisdn" to choice.msisdn, "amountNgwee" to amount.takeIf { typed.isNotBlank() })) }.onFailure { error = it.message }
                        now = System.currentTimeMillis(); busy = false
                    }
                }
                p.limitNgwee?.let { Sub("Mobile money allows up to ${Fees.formatK(it)} per payment.") }
                OutlineButton(if (p.receivedNgwee > 0) "Cancel and get a refund" else "Cancel order") { cancelling = true }
            }
            if (p.payments.isNotEmpty()) {
                HorizontalDivider(color = Selo.Line)
                p.payments.forEachIndexed { i, (a, at) -> KvRow("Payment ${i + 1} · ${payBy(at)}", Fees.formatK(a)) }
            }
        }
    }
    if (cancelling) AlertDialog({ cancelling = false }, containerColor = Color.White, title = { Text("Cancel this order?") },
        text = { Text(if (p.receivedNgwee > 0) "${Fees.formatK(p.receivedNgwee)} goes back to the mobile money number${if (p.payments.size > 1) "s" else ""} you paid from." else "Nothing has been charged.") },
        confirmButton = { TextButton({ cancelling = false; scope.launch { app.attempt("Order cancelled.") { app.backend.orderAction("cancel", o.id) } } }) { Text("Cancel order", color = Selo.Red) } },
        dismissButton = { TextButton({ cancelling = false }) { Text("Keep it") } })
}

/** Buyer of a car or property, fully paid: what happens next, and the release code once the seller starts the handover. */
@Composable
fun HandoverBuyerCard(o: Order) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    var code by remember(o.id, o.handoverCodeState) { mutableStateOf<String?>(null) }
    var note by remember { mutableStateOf<String?>(null) }
    val ctx = LocalContext.current
    DisposableEffect(code) { // no screenshots or app-switcher preview while the code is on screen
        val w = (ctx as? Activity)?.window?.takeIf { code != null }
        w?.addFlags(WindowManager.LayoutParams.FLAG_SECURE); onDispose { w?.clearFlags(WindowManager.LayoutParams.FLAG_SECURE) }
    }
    val what = if (o.handoverKind == "property") "property" else "car"
    SeloCard {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            if (!o.handoverStarted) {
                Text("Fully paid. Arrange the handover", fontWeight = FontWeight.ExtraBold, fontSize = 16.sp)
                Sub("${Fees.formatK(o.totalNgwee)} is held in Selo Escrow. Meet the seller and check the $what and its papers. When the seller starts the handover you'll get a 6-digit release code.")
            } else {
                Text("Your release code", fontWeight = FontWeight.ExtraBold, fontSize = 16.sp)
                NoteBox("Give this code to the seller only after you have checked and received the $what. It releases all your money.", Tone.WARN)
                code?.let { Text(it.toCharArray().joinToString(" "), fontSize = 34.sp, fontWeight = FontWeight.Black, color = Selo.Red, letterSpacing = 3.sp) }
                note?.let { Sub(it) }
                if (code == null) PrimaryButton("Show my code") { scope.launch {
                    runCatching { app.backend.orderAction("code", o.id) }.onSuccess { code = it["code"] as? String; note = if (code == null) "This code has expired or is locked. Get a new one." else null }.onFailure { note = it.message } } }
                OutlineButton("Send me a new code") { scope.launch { runCatching { app.backend.orderAction("newCode", o.id) }.onSuccess { code = null; note = "A new code was sent by SMS." }.onFailure { note = it.message } } }
            }
        }
    }
}

/** Seller: an order still being paid. Clear that nothing is released, with the option to give more time or cancel. */
@Composable
internal fun SellerPartPaidCard(o: Order) {
    val app = LocalAppState.current
    val p = o.payPlan ?: return
    val scope = rememberCoroutineScope()
    var ask by remember { mutableStateOf<String?>(null) }
    SeloCard {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(o.items.joinToString { "${it.title} × ${it.qty}" }, fontWeight = FontWeight.Bold)
            StatusChip("Part-paid, not yet released", Tone.WARN)
            PayProgress(p)
            Sub("Don't send or hand anything over yet. The money is in escrow and we'll tell you when it's fully paid. " +
                if (p.status == "OVERDUE") "The buyer's time has passed: give more time, or the order closes and the buyer is refunded." else "The buyer has until ${payBy(p.deadlineMs)}.")
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlineButton("Give 24 more hours", Modifier.weight(1f)) { scope.launch { app.attempt("The buyer has 24 more hours.") { app.backend.orderAction("extend", o.id, mapOf("hours" to 24)) } } }
                OutlineButton("Cancel order", Modifier.weight(1f)) { ask = "cancel" }
            }
        }
    }
    if (ask != null) AlertDialog({ ask = null }, containerColor = Color.White, title = { Text("Cancel this order?") }, text = { Text("The buyer gets back all ${Fees.formatK(p.receivedNgwee)} they paid, and the item is available again.") },
        confirmButton = { TextButton({ ask = null; scope.launch { app.attempt("Order cancelled. The buyer is being refunded.") { app.backend.orderAction("cancel", o.id) } } }) { Text("Cancel order", color = Selo.Red) } },
        dismissButton = { TextButton({ ask = null }) { Text("Keep it") } })
}

/** Seller of a car or property, fully paid: start the handover, then enter the buyer's code to be paid. */
@Composable
internal fun SellerHandoverCard(o: Order) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    var code by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    fun act(done: String?, f: suspend () -> Unit) { busy = true; error = null; scope.launch { runCatching { f() }.onSuccess { if (done != null) app.toast.value = done }.onFailure { error = it.message }; busy = false } }
    SeloCard {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(o.items.joinToString { it.title }, fontWeight = FontWeight.Bold)
            Text("${o.id} · ${o.buyerName}", color = Selo.Mute, fontSize = 12.sp)
            StatusChip("Fully paid · in escrow", Tone.OK)
            if (!o.handoverStarted) {
                Sub("Meet the buyer and let them check everything. Then start the handover: the buyer gets a release code by SMS.")
                PrimaryButton("Start handover", loading = busy) { act("The buyer has been sent their code.") { app.backend.orderAction("startHandover", o.id) } }
            } else {
                Sub("Ask the buyer for their 6-digit release code. ${Fees.formatK(o.goodsNgwee)}, less any platform fee, goes to your Selo Ledger when it's accepted.")
                SeloField("Buyer's release code", code, { code = it.filter(Char::isDigit).take(6) }, keyboard = KeyboardType.NumberPassword)
                PrimaryButton("Release payment", color = Selo.Green, loading = busy, enabled = code.length == 6) { act("Payment released to your Selo Ledger.") { app.backend.orderAction("release", o.id, mapOf("code" to code)) } }
                OutlineButton("Send the buyer a new code") { act("A new code was sent to the buyer.") { app.backend.orderAction("startHandover", o.id) } }
            }
            ErrorText(error)
        }
    }
}

/** Steps for a car or property: no rider. */
@Composable
fun HandoverTimeline(o: Order) = SeloCard {
    val done = o.state in listOf(OrderState.DELIVERED, OrderState.COMPLETED)
    listOf("Paid in full, held in escrow" to (o.state != OrderState.INITIATED), "Seller started the handover" to o.handoverStarted, "Release code given · seller paid" to done).forEach { (t, on) ->
        Text("${if (on) "✓" else "○"}  $t", color = if (on) Selo.GreenDark else Selo.Mute, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(vertical = 4.dp))
    }
}
