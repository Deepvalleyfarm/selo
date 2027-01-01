package selo.Nachipa01.ui.screens.buyer

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import selo.Nachipa01.data.model.Order
import selo.Nachipa01.data.model.OrderItem
import selo.Nachipa01.data.model.OrderState
import selo.Nachipa01.data.repo.CheckoutRequest
import selo.Nachipa01.domain.Fees
import selo.Nachipa01.domain.MenuOptions
import selo.Nachipa01.domain.Operator
import selo.Nachipa01.domain.Validation
import selo.Nachipa01.data.model.CartItem
import selo.Nachipa01.data.model.OrderQuoteResult
import selo.Nachipa01.data.model.Place
import selo.Nachipa01.ui.payments.*
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.components.*
import selo.Nachipa01.ui.theme.Selo

/**
 * B2: checkout (PRD v6.2 payments + v6.4 address system). [listingId] is "cart"; [select] pre-selects one item (Buy).
 * The delivery address comes from the shared address field; the server quotes the delivery fee from the road distance
 * between the seller and that address (labelled approximate when routing is unavailable). Totals are never typed.
 */
@Composable
fun CheckoutScreen(listingId: String, onBack: () -> Unit, onPaid: (String) -> Unit, select: String? = null) {
    val app = LocalAppState.current
    val cfg by app.config.collectAsState()
    // legacy "checkout/{listingId}" links become Buy: cart + that item selected
    LaunchedEffect(listingId) { if (listingId != "cart" && listingId.isNotBlank()) runCatching { app.backend.listing(listingId) }.getOrNull()?.let { if (!it.hasVariants && app.cart.none { c -> c.listing.id == it.id }) app.addToCart(it) } }
    val focus = select ?: listingId.takeIf { it != "cart" }
    var selected by remember(app.cart.size) { mutableStateOf(app.cart.map { it.key }.filter { focus == null || it == focus || it.substringBefore('#') == focus }.toSet().ifEmpty { app.cart.map { it.key }.toSet() }) }
    val items = app.cart.filter { it.key in selected }
    val saved by app.backend.savedAddresses().collectAsState(emptyList())
    var dropoff by remember { mutableStateOf<Place?>(null) }
    LaunchedEffect(saved) { if (dropoff == null) dropoff = saved.firstOrNull { it.isDefault }?.place ?: saved.firstOrNull()?.place }
    var quote by remember { mutableStateOf<OrderQuoteResult?>(null) }
    var quoting by remember { mutableStateOf(false) }
    var quoteError by remember { mutableStateOf<String?>(null) }
    var paying by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val choice = rememberPaymentChoice(app.session.value?.msisdn)
    val scope = rememberCoroutineScope()
    var pickupSms by remember { mutableStateOf(false) }
    var useRewards by remember { mutableStateOf(false) }; var rewardsNgwee by remember { mutableLongStateOf(0L) }
    var smsCoupon by remember { mutableStateOf<String?>(null) }
    var promo by remember { mutableStateOf<String?>(null) } // delivery promotion code applied (checked by the server)
    // Vehicle tariffs: null = the smallest suitable vehicle; requote bumps when the server says the price moved.
    var vehicle by remember { mutableStateOf<String?>(null) }
    var requote by remember { mutableIntStateOf(0) }
    var priceNotice by remember { mutableStateOf<String?>(null) }
    // Restaurant items (Phase 3–4): options per dish, delivery or collection, and a note for the kitchen.
    val restaurant = items.any { it.listing.restaurant }
    var fulfilment by remember { mutableStateOf("delivery") }
    val collection = restaurant && fulfilment == "collection"
    // Cars and property are handed over in person: the server says so (whatever the listing's category), and no address is asked for.
    var handover by remember { mutableStateOf<String?>(null) }
    val noDelivery = collection || handover != null
    var kitchenNote by remember { mutableStateOf("") }
    val picks = remember { mutableStateMapOf<String, Map<String, List<String>>>() }
    LaunchedEffect(items.map { it.listing.id }) { items.forEach { ci -> if (ci.listing.menuOptions.isNotEmpty() && ci.listing.id !in picks) picks[ci.listing.id] = MenuOptions.defaults(ci.listing.menuOptions) } }
    val modsProblem = items.firstNotNullOfOrNull { ci -> MenuOptions.problem(ci.listing.menuOptions, picks[ci.listing.id].orEmpty())?.let { "${ci.listing.title}: $it" } }
    fun orderItems() = items.map { OrderItem(it.listing.id, it.listing.title, it.qty, it.unitNgwee, picks[it.listing.id].orEmpty(), MenuOptions.labels(it.listing.menuOptions, picks[it.listing.id].orEmpty()),
        variantId = it.variant?.id, variantLabel = it.variant?.label) }
    val key = items.joinToString { "${it.key}:${it.qty}:${picks[it.listing.id]}" } + dropoff?.let { "@${it.lat},${it.lng}" } + "|$pickupSms|$smsCoupon|$collection|$vehicle|$requote|$promo"
    LaunchedEffect(key) {
        quote = null; quoteError = null
        if (items.isEmpty() || modsProblem != null) return@LaunchedEffect
        val d = if (collection) null else dropoff
        if (d != null && !d.inServiceArea) return@LaunchedEffect
        if (d == null && !collection) { // no address yet: only a car or property can be priced without one
            handover = null
            if (items.size == 1) runCatching { app.backend.orderQuote(orderItems(), null) }.getOrNull()?.takeIf { it.handover != null }?.let { handover = it.handover; quote = it }
            return@LaunchedEffect
        }
        quoting = true
        runCatching { app.backend.orderQuote(orderItems(), d, pickupSms && !collection, smsCoupon.takeIf { !collection }, if (collection) "collection" else "delivery", vehicle.takeIf { !collection }, promo.takeIf { !collection }) }
            .onSuccess { quote = it; handover = it.handover }.onFailure { quoteError = it.message ?: "Couldn't work out the delivery fee. Check your connection." }
        quoting = false
    }
    if (app.cart.isEmpty()) {
        Column(Modifier.fillMaxSize()) {
            SeloHeader("Checkout", onBack = onBack)
            Column(Modifier.fillMaxSize().padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
                Text("Your cart is empty.", color = Selo.Mute); Spacer(Modifier.height(12.dp)); OutlineButton("Back to shopping", onClick = onBack)
            }
        }
        return
    }
    val seller = app.cart.first().listing
    // Server says which products are unavailable (by product id); a sold-out size is unavailable on its own.
    val unavailable = app.cart.filter { it.listing.id in quote?.unavailable.orEmpty() || !app.inStock(it.listing) || (it.variant != null && it.variant.stock <= 0) }.map { it.key }.toSet()
    val payer = choice.msisdn
    val q = quote

    Column(Modifier.fillMaxSize()) {
        SeloHeader("Checkout", "${seller.sellerName} · ${items.sumOf { it.qty }} of ${app.cartCount} selected", onBack = onBack,
            trailing = { Icon(Icons.Outlined.Lock, null, tint = Color.White) })
        FormColumn {
            SeloCard {
                app.cart.toList().forEach { ci ->
                    val out = ci.key in unavailable
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Checkbox(ci.key in selected, { on -> selected = if (on) selected + ci.key else selected - ci.key },
                            colors = CheckboxDefaults.colors(checkedColor = Selo.Red))
                        Column(Modifier.weight(1f)) {
                            Text(ci.listing.title, fontWeight = FontWeight.SemiBold, maxLines = 1, color = if (out) Selo.Mute else Selo.Ink)
                            ci.variant?.let { Text("Size: ${it.label}", fontSize = 12.sp, color = Selo.Ink) }
                            Text(if (out) "Out of stock — remove to continue" else Fees.formatK(ci.unitNgwee) + " each", color = if (out) Selo.Red else Selo.Mute, fontSize = 12.sp)
                        }
                        TextButton({ app.setQty(ci.key, ci.qty - 1) }) { Text(if (ci.qty == 1) "✕" else "−", color = Selo.Red, fontSize = 18.sp) }
                        Text("${ci.qty}", fontWeight = FontWeight.Bold)
                        TextButton({ app.setQty(ci.key, ci.qty + 1) }, enabled = ci.qty < ci.maxQty) { Text("+", color = Selo.Red, fontSize = 18.sp) }
                    }
                    if (ci.key in selected && ci.listing.menuOptions.isNotEmpty())
                        MenuOptionsPicker(ci.listing.menuOptions, picks[ci.listing.id].orEmpty()) { picks[ci.listing.id] = it }
                }
            }
            if (restaurant) {
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    SeloChip("Delivery", !collection) { fulfilment = "delivery" }
                    SeloChip("Collect it myself", collection) { fulfilment = "collection" }
                }
                SeloField("Note for the kitchen (optional)", kitchenNote, { kitchenNote = it.take(200) }, placeholder = "e.g. no onions, extra napkins")
            }
            // Pickup is the seller's shop (fixed); the buyer chooses where it's delivered.
            if (handover != null) NoteBox("You meet the seller to collect this ${if (handover == "property") "property" else "car"}, so there's no delivery fee and no delivery address. The seller is paid only when you give them your release code.", Tone.INFO)
            else if (collection) NoteBox("You collect the order at the restaurant. When it's ready we'll text you a 4-digit pickup code to show at the counter. No delivery fee.", Tone.INFO)
            else RouteAddressCard(null, dropoff, onFrom = {}, onTo = { dropoff = it }, fromEditable = false,
                fixedFromTitle = seller.sellerName.ifBlank { "Seller's shop" }, fixedFromSub = "Pickup · the rider collects from the seller",
                toHint = "Deliver to…")
            quote?.takeIf { !noDelivery && it.vehicleOptions.size > 1 }?.let { qq ->
                Text("Delivery vehicle", fontWeight = FontWeight.Bold, fontSize = 14.sp)
                Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    qq.vehicleOptions.forEach { o -> SeloChip("${o.label} · ${Fees.formatK(o.deliveryNgwee)}", (qq.vehicleCategory ?: vehicle) == o.id) { vehicle = o.id; priceNotice = null } }
                }
                Text("We use the smallest vehicle that fits your order. Choose a bigger one for bulky items; only riders with that vehicle can take it.", color = Selo.Mute, fontSize = 12.sp)
            }
            PaymentMethodPicker(choice)
            if (!noDelivery) PickupSmsOption("Text me when the rider picks up my order", "SMS with the rider's name and arrival time", quote?.pickupSmsPriceNgwee ?: 150,
                pickupSms, { pickupSms = it }, smsCoupon, { smsCoupon = it }, quote?.smsCouponProblem, quote?.smsCouponDiscountNgwee ?: 0)
            if (!noDelivery) PromoCodeField(promo, quote?.promoMessage, quote?.promoProblem) { promo = it }
            quote?.let { qq -> GrowthRewardsOption(if (restaurant) "restaurant" else "product", qq.totalNgwee, useRewards, { useRewards = it }) { rewardsNgwee = it } }
            when {
                modsProblem != null -> NoteBox(modsProblem, Tone.WARN)
                !noDelivery && dropoff == null -> NoteBox("Choose a delivery address to see the delivery fee and total.")
                quoting -> Row(verticalAlignment = Alignment.CenterVertically) { CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp, color = Selo.Red); Text("  Working out the delivery fee…", color = Selo.Mute) }
                quoteError != null -> NoteBox(quoteError!!, Tone.BRAND)
                q?.handoverProblem != null -> NoteBox(q.handoverProblem, Tone.BRAND)
                q != null -> {
                    AmountBreakdown(buildList {
                        items.forEach { add(AmountLine("${it.listing.title}${it.variant?.let { v -> " (${v.label})" } ?: ""} × ${it.qty}", it.unitNgwee * it.qty)) }
                        // Listing discounts and Marketing Centre deals, as applied by the server (buyers pay exactly this).
                        if (q.savingsNgwee > 0) {
                            if (q.deals.isEmpty()) add(AmountLine("Discounts", -q.savingsNgwee))
                            else { q.deals.forEach { (t, v) -> add(AmountLine("Deal · $t", -v)) }
                                val other = q.savingsNgwee - q.deals.sumOf { it.second }; if (other > 0) add(AmountLine("Product discounts", -other)) }
                        }
                        if (q.modsNgwee != 0L) add(AmountLine("Options", q.modsNgwee))
                        if (handover != null) add(AmountLine("Handover in person · no delivery fee", 0))
                        if (!noDelivery) add(AmountLine("Delivery · ${q.vehicleLabel?.let { "$it · " } ?: ""}${if (q.approximate) "≈ " else ""}${"%.1f".format(q.distanceKm)} km" +
                            (q.promoCode?.let { " · promo $it" } ?: ""), q.deliveryNgwee))
                        if (q.serviceFeeNgwee > 0) add(AmountLine("Platform fee (${trimPct(cfg.buyerServiceFeePct)}%)", q.serviceFeeNgwee))
                        if (q.processingFeeNgwee > 0) add(AmountLine("Transaction fee (${trimPct(cfg.paymentProcessingPct)}%)", q.processingFeeNgwee))
                        if (q.pickupSmsFeeNgwee > 0) add(AmountLine("Pickup SMS notification", q.pickupSmsFeeNgwee))
                        if (q.smsCouponDiscountNgwee > 0) add(AmountLine("SMS coupon ${smsCoupon ?: ""}".trim(), -q.smsCouponDiscountNgwee))
                    })
                    if (!noDelivery) q.deliverySurcharges.filter { it.second > 0 }.forEach { (l, v) -> Text("Delivery includes $l: ${Fees.formatK(v)}", color = Selo.Mute, fontSize = 12.sp) }
                    priceNotice?.let { NoteBox(it, Tone.WARN) }
                    q.freeItems.forEach { Text("🎁 $it", color = Selo.GreenDark, fontWeight = FontWeight.Bold, fontSize = 13.sp) }
                    if (q.savingsNgwee > 0) Text("You save ${Fees.formatK(q.savingsNgwee)} on this order", color = Selo.GreenDark, fontWeight = FontWeight.ExtraBold, fontSize = 13.sp)
                    if (q.approximate) Text("Distance is approximate (straight line × road factor) because live routing isn't available right now.", color = Selo.AmberDark, fontSize = 12.sp)
                    if (q.payments > 1) NoteBox("Paid in ${q.payments} payments. Mobile money allows up to ${Fees.formatK(q.payLimitNgwee ?: 0)} at a time. You pay ${Fees.formatK(q.firstPaymentNgwee)} now and have ${q.payHours} hours to finish. " +
                        "All of it stays in escrow until you've paid in full${if (handover == null) " and your order is delivered" else ""}.", Tone.INFO, Icons.Outlined.Lock)
                    if (handover == null) if (collection) Text("Made at ${q.branchName ?: seller.sellerName}. We'll text you when it's ready to collect.", color = Selo.Mute, fontSize = 12.sp)
                    else Text(if (q.branchName != null) "Made at ${q.branchName}. Arrives about ${q.etaMin} min after a rider collects it." else "Arrives in about ${q.etaMin} min after a rider collects it.", color = Selo.Mute, fontSize = 12.sp)
                }
            }
            q?.let { qq ->
                val split = Fees.split(qq.goodsNgwee, qq.deliveryNgwee, cfg)
                Column(Modifier.fillMaxWidth().background(Selo.GreenTint, RoundedCornerShape(12.dp)).border(1.4.dp, Color(0xFFA7F0D2), RoundedCornerShape(12.dp)).padding(12.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Outlined.Lock, null, tint = Selo.GreenDark, modifier = Modifier.size(18.dp)); Spacer(Modifier.width(6.dp))
                        Text("Escrow lock protects this payment", color = Selo.GreenDark, fontWeight = FontWeight.ExtraBold)
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        listOf("1 · Locked" to "${Fees.formatK(qq.totalNgwee)} held by Selo", if (handover != null) "2 · Handed over" to "You give the seller your 6-digit code" else if (collection) "2 · Collected" to "You show your 4-digit pickup code" else "2 · Delivered" to "You give the rider your 5-digit code",
                            "3 · Released" to if (handover != null) "Seller ${Fees.formatK(split.sellerNetNgwee)}" else "Seller ${Fees.formatK(split.sellerNetNgwee)}, rider paid").forEach { (a, b) ->
                            Column(Modifier.weight(1f).background(Color.White, RoundedCornerShape(8.dp)).padding(6.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                                Text(a, fontWeight = FontWeight.Bold, fontSize = 11.sp, color = Color(0xFF065F46)); Text(b, fontSize = 10.sp, color = Color(0xFF065F46), textAlign = TextAlign.Center)
                            }
                        }
                    }
                }
            }
            if (unavailable.isNotEmpty()) OutlineButton("Remove out-of-stock items") { app.removeFromCart(unavailable); selected = selected - unavailable }
            ErrorText(error)
            PrimaryButton(if (q != null && rewardsNgwee >= q.totalNgwee) "Pay with Growth Rewards" else "Pay ${q?.let { if (it.payments > 1) Fees.formatK(minOf(it.firstPaymentNgwee, it.totalNgwee - rewardsNgwee)) + " now" else Fees.formatK(it.totalNgwee - rewardsNgwee) } ?: ""}" + (choice.operator?.let { " with ${it.label}" } ?: ""), color = Selo.Green, loading = paying,
                enabled = q != null && q.handoverProblem == null && payer != null && items.isNotEmpty() && unavailable.none { it in selected } && modsProblem == null && (noDelivery || dropoff?.inServiceArea == true)) {
                paying = true; error = null
                val d = if (noDelivery) null else dropoff!!
                scope.launch {
                    runCatching {
                        app.backend.checkout(CheckoutRequest(orderItems(),
                            seller.sellerUid, d?.let { listOfNotNull(it.short, it.address.takeIf { a -> a != it.short }).joinToString(", ") } ?: if (handover != null) "Handover in person" else "Collection", payer!!, q!!.distanceKm, seller.sellerName, d,
                            pickupSms = !noDelivery && (pickupSms || (smsCoupon != null && q.smsCouponProblem == null)), smsCouponCode = smsCoupon?.takeIf { !noDelivery && q.smsCouponProblem == null },
                            shareId = items.firstNotNullOfOrNull { app.shareIdFor[it.listing.id] },
                            fulfilment = if (collection) "collection" else "delivery", instructions = kitchenNote.trim().ifBlank { null }.takeIf { restaurant }, useGrowthCredits = useRewards && rewardsNgwee > 0,
                            vehicleCategory = q.vehicleCategory.takeIf { !noDelivery }, expectedDeliveryNgwee = q.deliveryNgwee.takeIf { !noDelivery }, promoCode = q.promoCode.takeIf { !noDelivery }, handover = handover))
                    }.onSuccess { app.removeFromCart(items.map { it.key }); onPaid(it) }
                        .onFailure { e ->
                            val m = e.message ?: ""
                            // Stale-price guard: the delivery price changed since this quote — fetch the new price and let the buyer review it.
                            if (m.contains("delivery price is now", ignoreCase = true)) { priceNotice = "$m The total below has been updated."; requote++ }
                            else error = m.ifBlank { "Payment could not be started. Try again." }
                        }
                    paying = false
                }
            }
            Sub("You'll get a ${choice.operator?.label ?: "mobile money"} prompt on ${payer?.let { Validation.maskMsisdn(it) } ?: "your phone"}. " +
                if (handover != null) "When you meet the seller you'll get a 6-digit release code. Give it only after you've checked everything." else if (collection) "The restaurant confirms your order first; if it can't, you're refunded in full." else "When the rider arrives you'll get a 5-digit delivery code — share it only once you have your order.")
        }
    }
}

/** Option groups for one restaurant dish: one row of chips per group (radio for single choice, checkboxes up to its max). */
@Composable
private fun MenuOptionsPicker(groups: List<MenuOptions.Group>, picks: Map<String, List<String>>, onChange: (Map<String, List<String>>) -> Unit) {
    Column(Modifier.padding(start = 48.dp, bottom = 6.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        groups.forEach { g ->
            Text("${g.name}${if (g.required) " *" else ""}${if (g.max > 1) " · up to ${g.max}" else ""}", fontSize = 12.sp, color = Selo.Mute, fontWeight = FontWeight.Bold)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                g.options.forEach { o ->
                    val label = o.name + if (o.priceNgwee > 0) " +${Fees.formatK(o.priceNgwee)}" else ""
                    if (o.available) SeloChip(label, o.id in picks[g.id].orEmpty()) { onChange(MenuOptions.toggle(g, picks, o.id)) }
                    else Text("$label (unavailable)", fontSize = 12.sp, color = Selo.Mute)
                }
            }
        }
    }
}

/** Restaurant orders: what the kitchen is doing, and the pickup code for collection orders. */
@Composable
private fun RestaurantProgress(o: Order) {
    val app = LocalAppState.current
    var code by remember(o.id) { mutableStateOf<String?>(null) }
    LaunchedEffect(o.id, o.fulfilment) { if (o.fulfilment == "collection") code = runCatching { app.backend.orderPickupCode(o.id) }.getOrNull() }
    val (title, sub) = when (o.kitchenStatus) {
        "awaiting_payment" -> "Waiting for your payment" to "Approve the mobile money prompt to send your order to the restaurant."
        "awaiting_acceptance" -> "Sent to ${o.sellerName}" to "Waiting for the restaurant to accept your order."
        "accepted" -> "Accepted" to "${o.branchName ?: o.sellerName} has your order."
        "preparing" -> "Being prepared" to "The kitchen is making your order."
        "ready" -> if (o.fulfilment == "collection") "Ready for collection" to "Go to ${o.branchName ?: o.sellerName} and show your pickup code." else "Ready" to "Packed and waiting for your rider."
        "collected" -> "Collected" to "Enjoy your meal!"
        "handed_over" -> "On the way" to "Your rider has your order."
        "rejected" -> "The restaurant couldn't take this order" to "Your full payment is being refunded."
        "cancelled" -> "Cancelled" to "Your full payment is being refunded."
        else -> "Order received" to ""
    }
    SeloCard {
        Text(title, fontWeight = FontWeight.ExtraBold, fontSize = 16.sp); if (sub.isNotBlank()) Sub(sub)
        if (o.fulfilment == "collection" && code != null && o.kitchenStatus !in setOf("collected", "rejected", "cancelled")) {
            Spacer(Modifier.height(8.dp))
            Text("Pickup code", color = Selo.Mute, fontSize = 12.sp)
            Text(code!!.toCharArray().joinToString(" "), fontSize = 34.sp, fontWeight = FontWeight.Black, color = Selo.Red, letterSpacing = 4.sp)
            Sub("Show this at the counter only when you collect. Staff can't hand over your order without it.")
        }
    }
}

private fun trimPct(p: Double) = if (p % 1.0 == 0.0) p.toLong().toString() else p.toString()

/** B3: waits for the mobile money prompt; on failure offers another number, on success shows the escrow lock. */
@Composable
fun EscrowLockedScreen(orderId: String, onTrack: (String) -> Unit) {
    val app = LocalAppState.current
    val cfg by app.config.collectAsState()
    val order by remember { app.backend.order(orderId) }.collectAsState(null)
    val scope = rememberCoroutineScope()
    var retrying by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val o = order
    val locked = o != null && o.state != OrderState.INITIATED && o.state != OrderState.CANCELLED
    val failed = o != null && !locked && o.paymentStatus == "FAILED"
    val choice = rememberPaymentChoice(app.session.value?.msisdn, startWithOther = true)
    Column(Modifier.fillMaxSize().background(Color.White).statusBarsPadding().verticalScroll(rememberScrollState()).padding(20.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Spacer(Modifier.height(20.dp))
        Box(Modifier.size(96.dp).background(when { locked -> Selo.Green; failed -> Selo.Red; else -> Selo.Amber }, RoundedCornerShape(26.dp)), contentAlignment = Alignment.Center) {
            when {
                locked -> Icon(Icons.Outlined.Lock, null, tint = Color.White, modifier = Modifier.size(48.dp))
                failed -> Icon(Icons.Outlined.ErrorOutline, null, tint = Color.White, modifier = Modifier.size(48.dp))
                else -> CircularProgressIndicator(color = Color.White)
            }
        }
        if (o?.payPlan != null && (o.state == OrderState.INITIATED || o.state == OrderState.CANCELLED)) {
            Text(if (o.state == OrderState.CANCELLED) "Order closed" else "Paying in parts", fontSize = 21.sp, fontWeight = FontWeight.ExtraBold)
            if (o.state == OrderState.CANCELLED) Sub(if (o.payPlan.receivedNgwee > 0) "${Fees.formatK(o.payPlan.receivedNgwee)} is on its way back to your mobile money." else "Nothing was charged.") else PayInPartsCard(o)
            OutlineButton("Go to my order") { onTrack(orderId) }
            return@Column
        }
        val payOp = o?.walletMsisdn?.let { Operator.detect(it) }
        Text(when { locked -> "Payment secured in escrow"; failed -> "Payment didn't go through"; else -> "Approve the prompt on your phone" },
            fontSize = 21.sp, fontWeight = FontWeight.ExtraBold, textAlign = TextAlign.Center)
        if (!locked && payOp != null && o?.walletMsisdn != null) Row(verticalAlignment = Alignment.CenterVertically) {
            OperatorMark(payOp, 30.dp); Spacer(Modifier.width(8.dp))
            Text("${payOp.label} · ${Validation.maskMsisdn(o.walletMsisdn)}", fontWeight = FontWeight.Bold)
        }
        Sub(when {
            locked -> "Your mobile money payment is confirmed."
            failed -> o?.paymentFailure ?: "The payment was declined."
            else -> "Enter your mobile money PIN on the prompt. Do not close the app."
        })
        if (o != null) {
            Text(Fees.formatK(o.totalNgwee), fontSize = 32.sp, fontWeight = FontWeight.ExtraBold, color = if (locked) Selo.Green else Selo.Ink)
            if (failed) {
                PaymentMethodPicker(choice, "Try again with", exclude = o.walletMsisdn)
                ErrorText(error)
                PrimaryButton("Pay ${Fees.formatK(o.totalNgwee)}" + (choice.operator?.let { " with ${it.label}" } ?: ""), color = Selo.Green, loading = retrying,
                    enabled = choice.msisdn != null) {
                    retrying = true; error = null
                    scope.launch { runCatching { app.backend.retryPayment(o.id, choice.msisdn!!) }.onFailure { error = it.message }; retrying = false }
                }
                Sub("Same order, same amount. Nothing has been charged yet.")
            } else {
                val split = Fees.split(o.goodsNgwee, o.deliveryNgwee, cfg)
                SeloCard {
                    Row(verticalAlignment = Alignment.CenterVertically) { Text("Held for seller (${o.sellerName})", Modifier.weight(1f), color = Selo.Mute, fontSize = 13.sp); StatusChip(if (locked) "Locked" else "Pending", if (locked) Tone.OK else Tone.WARN) }
                    KvRow(if (o.handoverKind != null) "  · released with your code at the handover" else if (o.paidByBuyerCode) "  · released with your delivery code" else "  · released at rider pickup", Fees.formatK(o.goodsNgwee))
                    if (o.handoverKind == null) { Row(verticalAlignment = Alignment.CenterVertically) { Text("Held for rider", Modifier.weight(1f), color = Selo.Mute, fontSize = 13.sp); StatusChip(if (locked) "Locked" else "Pending", if (locked) Tone.OK else Tone.WARN) }
                    KvRow("  · released after you confirm", Fees.formatK(o.deliveryNgwee)) }
                    if (o.serviceFeeNgwee + o.processingFeeNgwee > 0) KvRow("Platform and transaction fees", Fees.formatK(o.serviceFeeNgwee + o.processingFeeNgwee))
                    if (o.pickupSmsFeeNgwee > 0) KvRow("Pickup SMS notification", Fees.formatK(o.pickupSmsFeeNgwee))
                    if (o.smsCouponDiscountNgwee > 0) KvRow("SMS coupon", "−" + Fees.formatK(o.smsCouponDiscountNgwee))
                    HorizontalDivider(color = Selo.Line)
                    KvRow("Reference", o.lipilaRef ?: "SELO-COL-${o.id}", strong = true, mono = true)
                    Sub("Seller receives ${Fees.formatK(split.sellerNetNgwee)} after the ${Fees.formatK(split.platformFeeNgwee)} platform fee.")
                }
            }
        }
        if (!failed) {
            NoteBox(if (o?.handoverKind != null) "Fully paid. Meet the seller, check everything, then give them your release code. If something is wrong, don't share the code: report a problem in your order." else "Not delivered? Funds return to your wallet automatically. If no rider accepts in ${cfg.broadcastTimeoutMin} minutes you get a full refund.")
            PrimaryButton("Track my order", whyDisabled = "Waiting for your payment to be confirmed…", enabled = locked) { onTrack(orderId) }
            if (locked) OutlineButton("View receipt") { app.navRequest.value = "receipt/$orderId" }
        }
    }
}

private val timeline = listOf(
    OrderState.ESCROW_LOCKED to "Payment secured", OrderState.RIDER_ASSIGNED to "Rider assigned",
    OrderState.PICKED_UP to "Picked up", OrderState.IN_TRANSIT to "On the way to you", OrderState.DELIVERED to "Delivered",
)

@Composable
fun OrderTimeline(o: Order) {
    val order = OrderState.entries
    SeloCard {
        timeline.forEach { (st, label) ->
            val reached = order.indexOf(o.state) >= order.indexOf(st) && o.state !in listOf(OrderState.REFUNDED, OrderState.CANCELLED)
            val current = reached && timeline.indexOfFirst { it.first == st } == timeline.indexOfLast { order.indexOf(o.state) >= order.indexOf(it.first) }
            Row(Modifier.padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(22.dp).background(if (current && st != OrderState.DELIVERED) Selo.Purple else if (reached) Selo.Green else Color(0xFFE5E5EA), CircleShape),
                    contentAlignment = Alignment.Center) { if (reached && !(current && st != OrderState.DELIVERED)) Icon(Icons.Filled.Check, null, tint = Color.White, modifier = Modifier.size(13.dp)) }
                Spacer(Modifier.width(10.dp))
                Text(if (st == OrderState.PICKED_UP && !o.paidByBuyerCode) "$label · seller paid" else label, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f), color = if (reached) Selo.Ink else Selo.Mute)
                Text(o.timeline[st.name] ?: "", color = Selo.Mute, fontSize = 12.sp, maxLines = 1, softWrap = false, modifier = Modifier.padding(start = 8.dp))
            }
        }
    }
}

/** B4: live tracking, delivery code and remaining escrow. */
@Composable
fun TrackingScreen(orderId: String, onBack: () -> Unit) {
    val app = LocalAppState.current
    val order by remember { app.backend.order(orderId) }.collectAsState(null)
    val scope = rememberCoroutineScope()
    val o = order ?: return Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = Selo.Red) }
    Column(Modifier.fillMaxSize()) {
        SeloHeader("Order ${o.id}", "${o.zone} zone · ${o.items.sumOf { it.qty }} items", onBack = onBack)
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
            val ll = { a: Double?, b: Double? -> if (a != null && b != null) selo.Nachipa01.domain.route.LatLng(a, b) else null }
            if (o.handoverKind == null && o.state != OrderState.INITIATED) selo.Nachipa01.ui.maps.LiveTrackingMap(ll(o.pickupLat, o.pickupLng), ll(o.dropLat, o.dropLng), ll(o.riderLat, o.riderLng), o.trackingPolyline, o.etaMinutes)
            Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                if (o.kitchenStatus != null) RestaurantProgress(o)
                if (o.riderName != null) SeloCard {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Box(Modifier.size(42.dp).background(Selo.Red, CircleShape), contentAlignment = Alignment.Center) {
                            Text(o.riderName.split(" ").mapNotNull { it.firstOrNull() }.joinToString(""), color = Color.White, fontWeight = FontWeight.ExtraBold) }
                        Spacer(Modifier.width(10.dp))
                        Column(Modifier.weight(1f)) { Text(o.riderName, fontWeight = FontWeight.Bold); Text("★ 4.8 · Motorbike", color = Selo.Mute, fontSize = 12.sp) }
                        Icon(Icons.Outlined.Call, "Call rider", tint = Selo.Red)
                    }
                }
                if (o.state == OrderState.INITIATED && o.payPlan != null) PayInPartsCard(o)
                if (o.handoverKind != null && o.state == OrderState.ESCROW_LOCKED) HandoverBuyerCard(o)
                if (o.handoverKind != null) HandoverTimeline(o) else if (o.state != OrderState.INITIATED || o.payPlan == null) OrderTimeline(o)
                // Parcels v2 §9: the buyer is the receiver — a 5-digit code arrives when the rider is at the door
                val codes by selo.Nachipa01.push.DeliveryCodeStore.codes.collectAsState()
                val myCode = codes.firstOrNull { it.kind == "order" && it.orderId == o.id }
                var dialog by remember { mutableStateOf<String?>(null) }
                when (o.state) {
                    OrderState.AWAITING_DELIVERY_CODE -> Column(Modifier.fillMaxWidth().background(Selo.Red, RoundedCornerShape(16.dp))
                        .clickable { app.navRequest.value = "code/order/${o.id}" }.padding(16.dp)) {
                        Text("Your rider has arrived", color = Color.White, fontWeight = FontWeight.ExtraBold, fontSize = 18.sp)
                        Text(if (myCode != null) "Tap to open your 5-digit delivery code. Give it to the rider only once you have your order." else "Your code was sent by SMS to your number.",
                            color = Color.White, fontSize = 13.sp)
                        if (myCode != null) Text("Open delivery code ›", color = Color.White, fontWeight = FontWeight.ExtraBold, modifier = Modifier.padding(top = 8.dp))
                    }
                    OrderState.DELIVERED -> {
                        NoteBox(if (o.handoverKind != null) "Handed over. Your code released the money to the seller." else "Delivered and confirmed with your code. The seller and rider have been paid from escrow.", Tone.OK, Icons.Outlined.CheckCircle)
                        PrimaryButton("Confirm receipt", color = Selo.Green) { scope.launch { app.attempt("Receipt confirmed. Thank you!") { app.backend.confirmReceipt("order", o.id) } } }
                    }
                    OrderState.COMPLETED -> NoteBox("Completed. Thank you for using Selo Escrow.", Tone.OK, Icons.Outlined.CheckCircle)
                    OrderState.DELIVERY_FAILED -> NoteBox("The delivery couldn't be completed. Support will contact you about your refund.", Tone.BRAND)
                    OrderState.INITIATED -> if (o.payPlan == null) NoteBox("Waiting for your payment.")
                    OrderState.CANCELLED, OrderState.REFUNDED -> NoteBox("This order was closed. Money you paid goes back to the mobile money number you paid from.", Tone.BRAND)
                    OrderState.DISPUTED -> NoteBox("Under review. ${Fees.formatK(o.totalNgwee)} is frozen until SeloNaChipa decides.", Tone.WARN)
                    else -> if (o.handoverKind != null) NoteBox("${Fees.formatK(o.totalNgwee)} is held in Selo Escrow. The seller is paid only when they enter your release code.", Tone.OK, Icons.Outlined.Shield)
                    else NoteBox("Escrow active — ${Fees.formatK(o.totalNgwee)} held. When the rider arrives you'll get a 5-digit code; ${if (o.paidByBuyerCode) "nobody is paid until the rider enters it" else "it confirms your delivery and pays the rider"}.", Tone.OK, Icons.Outlined.Shield)
                }
                if (o.handoverKind == null && o.state in listOf(OrderState.DELIVERED, OrderState.COMPLETED)) OutlineButton("Rate the rider") { dialog = "rate" }
                if (o.state in listOf(OrderState.DELIVERED, OrderState.COMPLETED, OrderState.DELIVERY_FAILED, OrderState.IN_TRANSIT, OrderState.AWAITING_DELIVERY_CODE) || (o.handoverKind != null && o.state == OrderState.ESCROW_LOCKED)) OutlineButton("Report an issue") { dialog = "issue" }
                when (dialog) {
                    "rate" -> RateDialog("order", o.id, o.riderName ?: "the rider", { dialog = null }) { dialog = null }
                    "issue" -> IssueDialog("order", o.id, { dialog = null }) { dialog = null; app.toast.value = "Issue reported. Support replies within 24 hours." }
                }
            }
        }
    }
}

/** Delivery promotion code at checkout (e.g. SELOTEST1). The server decides; this only shows its answer. */
@Composable
fun PromoCodeField(applied: String?, message: String?, problem: String?, onApply: (String?) -> Unit) {
    var text by remember(applied) { mutableStateOf(applied ?: "") }
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text("Promotion code", fontWeight = FontWeight.Bold, fontSize = 14.sp)
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            SeloField("Enter a code", text, { text = it.uppercase().filter { c -> c.isLetterOrDigit() }.take(20) }, modifier = Modifier.weight(1f))
            if (applied != null && problem == null) OutlineButton("Remove", modifier = Modifier.width(110.dp)) { text = ""; onApply(null) }
            else OutlineButton("Apply", modifier = Modifier.width(110.dp)) { onApply(text.ifBlank { null }) }
        }
        if (applied != null && message != null) NoteBox(message, Tone.OK, Icons.Outlined.CheckCircle)
        if (applied != null && problem != null) NoteBox("$problem The normal delivery fee applies.", Tone.WARN)
    }
}
