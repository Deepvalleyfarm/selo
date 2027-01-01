package selo.Nachipa01.ui.screens.buyer

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.HelpOutline
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.navigation.NavHostController
import kotlinx.coroutines.launch
import selo.Nachipa01.data.model.Listing
import selo.Nachipa01.data.model.Order
import selo.Nachipa01.data.model.OrderState
import selo.Nachipa01.domain.Fees
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.components.*
import selo.Nachipa01.ui.theme.Selo

private val buyerTabs = listOf(
    NavItem("discover", Icons.Outlined.PlayCircle, "Discover"), NavItem("home", Icons.Outlined.Home, "Home"),
    NavItem("search", Icons.Outlined.Search, "Search"), NavItem("account", Icons.Outlined.Person, "Account"),
)
private val cartItem = NavItem("cart", Icons.Outlined.ShoppingCart, "Cart")

@Composable
fun BuyerShell(nav: NavHostController, initialTab: String = "discover", onLogout: () -> Unit) {
    // The full-screen feed is the primary buyer experience (PRD v6.1 §5.1)
    var tab by rememberSaveable { mutableStateOf(initialTab) }
    val open: (Listing) -> Unit = { nav.navigate("listing/${it.id}") }
    Scaffold(bottomBar = { SeloBottomBar(buyerTabs, cartItem, tab, centerBadge = LocalAppState.current.cartCount) { tab = it } }, containerColor = Selo.Surface) { pad ->
        Box(Modifier.padding(bottom = pad.calculateBottomPadding())) {
            when (tab) {
                // Discover has two full-screen feeds: Shop (products) and Cars & Property (cars, homes, land, rentals).
                "discover" -> Box(Modifier.fillMaxSize()) {
                    var mode by rememberSaveable { mutableStateOf("shop") }
                    if (mode == "shop") selo.Nachipa01.ui.screens.discover.DiscoverScreen(onBuy = { nav.navigate("checkout/${it.id}") })
                    else selo.Nachipa01.ui.screens.market.MarketFeedScreen(open = { r -> nav.navigate(r) }, topInset = 40.dp)
                    FeedModeSwitch(mode) { mode = it }
                }
                "home" -> BuyerHome(onParcel = { nav.navigate("parcel") }, onCategory = { c -> tab = if (c == "cart") "cart" else "search" }, onOrders = { tab = "orders" }, onOpen = open,
                    onShops = { nav.navigate("shops") })
                "search" -> selo.Nachipa01.ui.screens.discover.SearchScreen(onOpen = open)
                "cart" -> CartScreen(onCheckout = { nav.navigate("checkout/cart") }, onBrowse = { tab = "discover" })
                "orders" -> BuyerOrders(onOpen = { o -> nav.navigate(if (o.isParcel) "parcelTrack/${o.id}" else "track/${o.id}") })
                "account" -> BuyerProfile(onLogout, onOrders = { tab = "orders" }, onOpen = open)
            }
        }
    }
}

/** Shop | Cars & Property, centred over the feed. In Shop it sits below the feed's own top row (mute + category chip). */
@Composable
private fun BoxScope.FeedModeSwitch(mode: String, onChange: (String) -> Unit) =
    Row(Modifier.align(Alignment.TopCenter).statusBarsPadding().padding(top = if (mode == "shop") 50.dp else 4.dp).clip(RoundedCornerShape(18.dp)).background(Color.Black.copy(alpha = .35f)).padding(3.dp)) {
        listOf("shop" to "Shop", "market" to "Cars & Property").forEach { (k, l) ->
            Text(l, color = Color.White, fontWeight = if (mode == k) FontWeight.ExtraBold else FontWeight.Medium, fontSize = 14.sp,
                modifier = Modifier.clip(RoundedCornerShape(15.dp)).background(if (mode == k) Selo.Red else Color.Transparent)
                    .clickable(onClickLabel = "Show $l") { onChange(k) }.padding(horizontal = 14.dp, vertical = 6.dp))
        }
    }

@Composable
private fun BuyerHome(onParcel: () -> Unit, onCategory: (String) -> Unit, onOrders: () -> Unit, onOpen: (Listing) -> Unit, onShops: () -> Unit = {}) {
    val app = LocalAppState.current
    var pill by remember { mutableIntStateOf(0) }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        Box {
            Column(Modifier.fillMaxWidth().background(Selo.Red).statusBarsPadding().padding(16.dp).height(64.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    IconButton({ app.navRequest.value = "account?r=profile" }) { Avatar(app.session.value?.photoUrl, app.session.value?.fullName ?: "", 32.dp) }
                    Spacer(Modifier.weight(1f)); Wordmark(onRed = true, height = 21.dp); Spacer(Modifier.weight(1f))
                    IconButton({ app.navRequest.value = "account?r=inbox" }) { Icon(Icons.Outlined.Notifications, "Notifications", tint = Color.White) }
                }
            }
        }
        WalletCard("Quick actions", "Pay with Airtel Money, MTN MoMo or Zamtel Kwacha at checkout", null,
            listOf(QuickAction(Icons.Outlined.ShoppingCart, "Cart") { onCategory("cart") }, QuickAction(Icons.Outlined.Map, "Map", onShops), QuickAction(Icons.Outlined.Inventory2, "Orders", onOrders)), Modifier.padding(horizontal = 14.dp).offset(y = (-10).dp))
        // Sponsored banners from the back office Banner studio (those set to show on the home screen).
        val ads by app.adverts.collectAsState()
        val homeAds = ads.filter { it.showsOn("home") }
        if (homeAds.isNotEmpty()) selo.Nachipa01.ui.components.AdvertCarousel(homeAds, onDark = false, modifier = Modifier.padding(bottom = 10.dp)) {
            selo.Nachipa01.ui.components.openAdvert(app, it, signedIn = true)
        }
        // Send Parcel (and Book a Ride where it's on) one tap from Home.
        selo.Nachipa01.ui.components.HomeServiceTiles(Modifier.padding(horizontal = 14.dp).padding(bottom = 6.dp))
        selo.Nachipa01.ui.screens.discover.StoriesRow(onOpen)
        PillTabs(listOf("For you", "Nearby", "Deals"), pill) { pill = it }
        val tiles = listOf<Triple<ImageVector, String, String?>>(
            Triple(Icons.Outlined.Eco, "Fresh produce", null), Triple(Icons.Outlined.PhoneAndroid, "Electronics", null),
            Triple(Icons.Outlined.Checkroom, "Fashion", null), Triple(Icons.Outlined.LunchDining, "Fast food", null),
            Triple(Icons.Outlined.AutoAwesome, "SeloWizard", "New"), Triple(Icons.Outlined.Shield, "Insure parcel", null),
            Triple(Icons.Outlined.Handyman, "Hardware", null), Triple(Icons.Outlined.GridView, "All", null))
        tiles.chunked(4).forEach { row ->
            Row(Modifier.padding(horizontal = 12.dp, vertical = 6.dp)) {
                row.forEach { (i, l, b) -> CategoryTile(i, l, b, Modifier.weight(1f)) { when (l) { "Insure parcel" -> onParcel(); "Fashion" -> app.navRequest.value = "fashion"; else -> onCategory(l) } } }
            }
        }
        selo.Nachipa01.ui.screens.discover.HomeRails(onOpen)
        Box(Modifier.padding(14.dp)) { PromoBanner("Pay safely with Selo Escrow", "Your money is held until your order is on its way.") }
    }
}

fun stateLabel(s: OrderState) = when (s) {
    OrderState.INITIATED -> "Awaiting payment" to Tone.GREY; OrderState.ESCROW_LOCKED, OrderState.BROADCASTING -> "Finding rider" to Tone.WARN
    OrderState.RIDER_ASSIGNED -> "Rider assigned" to Tone.INFO; OrderState.PICKED_UP, OrderState.IN_TRANSIT -> "En route" to Tone.FUND
    OrderState.DELIVERED -> "Delivered" to Tone.OK; OrderState.REFUNDED -> "Refunded" to Tone.GREY
    OrderState.CANCELLED -> "Cancelled" to Tone.GREY; OrderState.PAYOUT_PENDING_RETRY -> "Delivered" to Tone.OK
    OrderState.AWAITING_DELIVERY_CODE -> "Rider arrived" to Tone.WARN; OrderState.COMPLETED -> "Completed" to Tone.OK
    OrderState.DELIVERY_FAILED -> "Delivery failed" to Tone.BRAND; OrderState.DISPUTED -> "Under review" to Tone.BRAND
}

/** The chip for one order: part-paid orders and in-person handovers say what they are waiting for. */
fun orderLabel(o: selo.Nachipa01.data.model.Order) = when {
    o.partPaid -> "Part-paid ${(o.payPlan!!.progress * 100).toInt()}%" to Tone.WARN
    o.handoverKind != null && o.state == OrderState.ESCROW_LOCKED -> (if (o.handoverStarted) "Handover started" else "Paid · arrange handover") to Tone.INFO
    o.handoverKind != null && o.state == OrderState.DELIVERED -> "Handed over" to Tone.OK
    else -> stateLabel(o.state)
}

/** Cart (PRD v6.2): items from one seller; the total is worked out at checkout with delivery and fees. */
@Composable
private fun CartScreen(onCheckout: () -> Unit, onBrowse: () -> Unit) {
    val app = LocalAppState.current
    val cfg by app.config.collectAsState()
    Column(Modifier.fillMaxSize()) {
        SeloHeader("Your cart", if (app.cart.isEmpty()) "Nothing added yet" else "From ${app.cart.first().listing.sellerName}")
        FormColumn {
            if (app.cart.isEmpty()) {
                Column(Modifier.fillMaxWidth().padding(vertical = 40.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Icon(Icons.Outlined.ShoppingCart, null, tint = Selo.Grey, modifier = Modifier.size(56.dp))
                    Text("Your cart is empty", fontWeight = FontWeight.ExtraBold, fontSize = 17.sp)
                    Sub("Open a listing's details in Discover and tap Add to cart.")
                    OutlineButton("Browse listings", onClick = onBrowse)
                }
                return@FormColumn
            }
            app.cart.toList().forEach { ci ->
                SeloCard {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Box(Modifier.size(54.dp).background(Selo.RedTint, RoundedCornerShape(10.dp)), contentAlignment = Alignment.Center) {
                            if (ci.listing.thumbUrl != null) selo.Nachipa01.ui.components.ProductImage(ci.listing.thumbUrl, null, Modifier.fillMaxSize().clip(RoundedCornerShape(10.dp)),
                                selo.Nachipa01.ui.components.Backdrop.LIGHT)
                            else Icon(Icons.Outlined.Inventory2, null, tint = Selo.Red)
                        }
                        Spacer(Modifier.width(10.dp))
                        Column(Modifier.weight(1f)) {
                            Text(ci.listing.title, fontWeight = FontWeight.SemiBold, maxLines = 2)
                            ci.variant?.let { Text(it.label, color = Selo.Mute, fontSize = 12.sp) }
                            Text(Fees.formatK(ci.unitNgwee * ci.qty), color = Selo.Red, fontWeight = FontWeight.ExtraBold)
                        }
                        TextButton({ app.setQty(ci.key, ci.qty - 1) }) { Text(if (ci.qty == 1) "✕" else "−", color = Selo.Red, fontSize = 18.sp) }
                        Text("${ci.qty}", fontWeight = FontWeight.Bold)
                        TextButton({ app.setQty(ci.key, ci.qty + 1) }, enabled = ci.qty < ci.maxQty) { Text("+", color = Selo.Red, fontSize = 18.sp) }
                    }
                }
            }
            val goods = app.cart.sumOf { it.unitNgwee * it.qty }
            SeloCard {
                KvRow("Items (${app.cartCount})", Fees.formatK(goods))
                KvRow("Delivery, platform and transaction fees", "at checkout")
            }
            PrimaryButton("Checkout · ${Fees.formatK(goods)} + fees", color = Selo.Green, onClick = onCheckout)
            if (cfg.paymentProcessingPct > 0 || cfg.buyerServiceFeePct > 0) Sub("Your registered mobile money number pays by default. You can switch numbers at checkout.")
        }
    }
}

@Composable
private fun BuyerOrders(onOpen: (Order) -> Unit) {
    val orders by LocalAppState.current.backend.buyerOrders().collectAsState(emptyList())
    Column(Modifier.fillMaxSize()) {
        SeloHeader("My orders", "${orders.size} orders")
        FormColumn {
            if (orders.isEmpty()) NoteBox("No orders yet. Find something on Home and pay safely with Selo Escrow.")
            orders.forEach { o ->
                val (label, tone) = orderLabel(o)
                SeloCard(Modifier.clickable { onOpen(o) }) {
                    Row { Text(o.id, color = Selo.Mute, fontSize = 12.sp, modifier = Modifier.weight(1f)); StatusChip(label, tone) }
                    Text(o.items.joinToString { "${it.title} × ${it.qty}" }, fontWeight = FontWeight.Bold)
                    Text(Fees.formatK(o.totalNgwee), color = Selo.Red, fontWeight = FontWeight.ExtraBold)
                }
            }
        }
    }
}

@Composable
private fun BuyerProfile(onLogout: () -> Unit, onOrders: () -> Unit, onOpen: (Listing) -> Unit) {
    val app = LocalAppState.current
    val u = app.session.value
    val scope = rememberCoroutineScope()
    var confirm by remember { mutableStateOf(false) }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        Column(Modifier.fillMaxWidth().background(Selo.Red).statusBarsPadding().padding(16.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) { Text("My profile", color = Color.White, fontWeight = FontWeight.ExtraBold, fontSize = 16.sp, modifier = Modifier.weight(1f))
                IconButton({ app.navRequest.value = "account?r=profile" }) { Icon(Icons.Outlined.Edit, "Edit profile", tint = Color.White) } }
            Box(Modifier.padding(top = 8.dp).size(76.dp).background(Color.White, CircleShape), contentAlignment = Alignment.Center) {
                Text(u?.fullName?.split(" ")?.mapNotNull { it.firstOrNull() }?.take(2)?.joinToString("") ?: "", color = Selo.Red, fontWeight = FontWeight.ExtraBold, fontSize = 26.sp)
            }
            Text(u?.fullName ?: "", color = Color.White, fontWeight = FontWeight.ExtraBold, fontSize = 18.sp, modifier = Modifier.padding(top = 6.dp))
            Text("${u?.area ?: ""} · Member since ${u?.memberSince ?: ""}", color = Color.White.copy(alpha = .9f), fontSize = 12.sp)
            Spacer(Modifier.height(6.dp))
            Text("VERIFIED BUYER", color = Selo.GreenDark, fontSize = 10.sp, fontWeight = FontWeight.ExtraBold, modifier = Modifier.background(Color.White, RoundedCornerShape(9.dp)).padding(horizontal = 8.dp, vertical = 3.dp))
        }
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                val myOrders by app.backend.buyerOrders().collectAsState(emptyList())
                val lists by app.backend.wishlists().collectAsState(emptyList())
                StatCard("${myOrders.size}", "Orders", Modifier.weight(1f))
                StatCard(Fees.formatK(myOrders.filter { it.state !in listOf(OrderState.REFUNDED, OrderState.CANCELLED, OrderState.INITIATED) }.sumOf { it.totalNgwee }).removeSuffix(".00"), "Total spent", Modifier.weight(1f))
                StatCard("${lists.sumOf { it.itemIds.size }}", "Saved", Modifier.weight(1f))
            }
            selo.Nachipa01.ui.screens.account.GroupedHeadings(listOf("Liked & saved", "Automotive", "Parcels", "Privacy", "Account & support")) { group ->
                when (group) {
                    "Liked & saved" -> selo.Nachipa01.ui.screens.discover.LikedSavedTabs(onOpen)
                    "Automotive" -> selo.Nachipa01.ui.components.AutomotiveCard()
"Parcels" -> selo.Nachipa01.ui.components.ParcelServicesCard()
                    "Privacy" -> {
                    SeloCard {
                        var consent by rememberSaveable { mutableStateOf(false) }
                        var age by rememberSaveable { mutableStateOf<String?>(null) }
                        SwitchRow("Let sellers contact me", consent, { consent = it; scope.launch { app.backend.setLeadConsent(it, age) } },
                            sub = "Off by default. When on, sellers of items you like, save or ask about may receive your name and number.")
                        Text("Age range (optional, helps sellers understand their audience)", fontSize = 12.sp, color = Selo.Mute)
                        @OptIn(ExperimentalLayoutApi::class) FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            selo.Nachipa01.domain.Taxonomy.AGE_BANDS.forEach { b -> SeloChip(b, age == b) { age = if (age == b) null else b; scope.launch { app.backend.setLeadConsent(consent, age) } } }
                        }
                    }
                    }
                    else -> {
                        selo.Nachipa01.ui.screens.account.AccountSettingsCard(open = { app.navRequest.value = "account?r=$it" },
                            extra = listOf(Triple(Icons.Outlined.Inventory2, "My orders", onOrders)))
                        OutlineButton("Log out") { confirm = true }
                    }
                }
            }
            Spacer(Modifier.height(32.dp))
        }
    }
    if (confirm) AlertDialog({ confirm = false }, title = { Text("Are you sure you want to log out?") },
        confirmButton = { TextButton({ scope.launch { app.backend.logout(); onLogout() } }) { Text("Log out", color = Selo.Red) } },
        dismissButton = { TextButton({ confirm = false }) { Text("Cancel") } })
}
