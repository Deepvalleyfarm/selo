package selo.Nachipa01.ui.nav

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.lifecycle.viewModelScope
import androidx.navigation.NavGraph
import androidx.navigation.NavGraphBuilder
import androidx.navigation.createGraph
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeoutOrNull
import androidx.compose.ui.unit.sp
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.clickable
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.Info
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.ui.unit.dp
import androidx.navigation.NavHostController
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import selo.Nachipa01.data.model.AccountStatus
import selo.Nachipa01.data.model.Role
import selo.Nachipa01.data.model.SessionUser
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.screens.agent.AgentHomeScreen
import selo.Nachipa01.ui.screens.auth.*
import selo.Nachipa01.ui.screens.buyer.*
import selo.Nachipa01.ui.screens.rider.RiderShell
import selo.Nachipa01.ui.screens.seller.*

object R {
    const val WELCOME = "welcome"; const val ROLE = "role"; const val REGISTER = "register/{role}"
    const val REG_DONE = "regDone"; const val FORGOT = "forgot"; const val PENDING = "pending"
    const val BUYER = "buyer"; const val CHECKOUT = "checkout/{listingId}?select={select}"; const val PROMOTE = "promote/{listingId}/{type}"; const val PROMOTION = "promotion/{promoId}"; const val ESCROW = "escrow/{orderId}"
    const val TRACK = "track/{orderId}"; const val PARCEL = "parcel"; const val PARCEL_SEND = "parcelSend"; const val PARCEL_TRACK = "parcelTrack/{orderId}"; const val CODE = "code/{kind}/{id}"
    const val SELLER = "seller"; const val ADD_LISTING = "addListing"; const val CAMERA = "camera"; const val EDITOR = "videoEditor"; const val AI = "ai"
    const val REVIEW = "review"; const val RIDER = "rider"; const val AGENT = "agent"
    const val PHOTOS = "photos"; const val RESTAURANT = "restaurantHq"; const val PHOTO_BG = "photoBackground"; const val PREVIEW = "previewListing"; const val LISTING = "listing/{id}"
}

/** The one place that decides which portal a role may enter (PRD Part 8: never the wrong portal). */
fun portalFor(u: SessionUser): String = when {
    u.role == Role.BUYER -> R.BUYER
    u.status != AccountStatus.ACTIVE && u.role == Role.RIDER -> R.PENDING
    u.status != AccountStatus.ACTIVE && u.role == Role.SELLER -> R.PENDING
    u.role == Role.SELLER -> R.SELLER
    u.role == Role.AGENT -> R.AGENT
    else -> R.RIDER
}

fun NavHostController.goHome(u: SessionUser) = navigate(portalFor(u)) { popUpTo(0) { inclusive = true } }

/** Longest the launch screen waits for the saved session before showing log in (it normally takes a few hundredths of a second). */
private const val FIRST_SCREEN_WAIT_MS = 1_500L

@Composable
fun SeloNavHost(onSignedIn: (SessionUser) -> Unit) {
    val nav = rememberNavController()
    val app = LocalAppState.current
    // Screens opened go to the platform activity log (with errors shown), so support can follow what happened.
    androidx.compose.runtime.DisposableEffect(nav) {
        val l = androidx.navigation.NavController.OnDestinationChangedListener { _, d, _ -> selo.Nachipa01.data.log.ActivityLog.screen(d.route) }
        nav.addOnDestinationChangedListener(l); onDispose { nav.removeOnDestinationChangedListener(l) }
    }
    // Which screen to open with: the signed-in person's home, or log in. Saved, so a restored app keeps its back stack.
    // Known straight away when this phone was left signed out: log in is then part of the very first frame.
    val opening = remember { booleanArrayOf(false) }
    var start by rememberSaveable { opening[0] = true; mutableStateOf(if (app.backend.lastSignedOut()) R.WELCOME else null) }
    val reopened = remember { !opening[0] }
    if (start != null) app.firstScreenKnown = true
    // The app has over 100 screens, and preparing all of them took a large part of every start. Only log in, sign-up and the
    // home screens are prepared before the first one shows; the rest are prepared on another thread right after it.
    var ready by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        suspend fun openHome(u: SessionUser?) { if (u == null) return; snapshotFlow { ready }.first { it }; if (app.session.value == null) { app.signedIn(u); nav.goHome(u) } }
        if (reopened) {   // rotated, or brought back by Android: ask Firebase again, never the answer from when the app started
            app.firstScreenKnown = true
            if (app.session.value == null) openHome(app.backend.restoreSession())
            return@LaunchedEffect
        }
        if (start != null) { openHome(app.restored.await()); return@LaunchedEffect }
        val known = withTimeoutOrNull(FIRST_SCREEN_WAIT_MS) { listOf(app.restored.await()) }
        val u = known?.first()
        if (u != null) app.signedIn(u)
        start = u?.let { portalFor(it) } ?: R.WELCOME
        app.firstScreenKnown = true
        if (known == null) openHome(app.restored.await())   // no saved profile yet and a slow network: log in shows meanwhile
    }
    // Signed in on another phone → this phone signs out (one phone per account; web portals are unaffected).
    LaunchedEffect(app.session.value?.uid) {
        if (app.session.value == null) return@LaunchedEffect
        app.backend.sessionReplaced().collect { replaced ->
            if (!replaced) return@collect
            runCatching { app.backend.logout() }
            app.session.value = null
            app.info("You signed in on another phone, so this phone was signed out.")
            nav.navigate(R.WELCOME) { popUpTo(0) }
        }
    }
    val signedIn: (SessionUser) -> Unit = { u -> app.signedIn(u); onSignedIn(u) }
    // selonachipa://listing/{id} and https://…/l/{id} open the listing once a session exists
    val pending = app.pendingListingId.value
    LaunchedEffect(pending, app.session.value, ready) {
        if (ready && pending != null && app.session.value != null) { app.pendingListingId.value = null; nav.navigate("listing/$pending") }
    }
    val pendingRoute = app.pendingRoute.value
    LaunchedEffect(pendingRoute, app.session.value, ready) {
        if (ready && pendingRoute != null && app.session.value != null) { app.pendingRoute.value = null; runCatching { nav.navigate(pendingRoute) } }
    }
    // WhatsApp "Buy now": once logged in or signed up, go straight to checkout for that listing (buyers), else open it.
    val link = app.pendingLink.value
    LaunchedEffect(link, app.session.value, ready) {
        if (!ready) return@LaunchedEffect
        val s = app.session.value ?: return@LaunchedEffect
        val p = link ?: return@LaunchedEffect
        app.pendingLink.value = null; app.persistPendingLink(null)
        p.shareId?.let { app.shareIdFor[p.listingId] = it }
        if (p.buy && s.role == selo.Nachipa01.data.model.Role.BUYER) {
            val l = runCatching { app.backend.listing(p.listingId) }.getOrNull()
            if (l != null && app.inStock(l) && !l.isExternal) { app.buyNow(l); return@LaunchedEffect }
            if (l != null && !app.inStock(l)) app.toast.value = "${l.title} is out of stock right now."
        } else if (p.buy) app.toast.value = "Buying needs a buyer account. Here's the listing."
        runCatching { nav.navigate("listing/${p.listingId}") }
    }

    // product buttons and notifications ask for navigation through AppState
    val req = app.navRequest.value
    LaunchedEffect(req, ready) { if (ready && req != null) { app.navRequest.value = null
        // Switching back to the shop profile: return to the seller dashboard instead of stacking another copy.
        if (req == "sellerHome") { if (!nav.popBackStack(R.SELLER, false)) runCatching { nav.navigate(R.SELLER) { popUpTo(0) } } }
        // After deleting an account: the welcome screen, with nothing to go back to.
        else if (req == "welcome") nav.navigate(R.WELCOME) { popUpTo(0) }
        else runCatching { nav.navigate(req) } } }
    val ext = app.openExternal.value
    val uri = androidx.compose.ui.platform.LocalUriHandler.current
    LaunchedEffect(ext) { if (ext != null) { app.openExternal.value = null; runCatching { uri.openUri(ext) }.onFailure { app.toast.value = "Couldn't open the link." } } }
    // Edge-to-edge: keep every screen's last button above the phone's navigation bar and the keyboard (the bar area is
    // painted white so it blends with the bottom tab bar). Status-bar space is still handled per screen for full-bleed headers.
    androidx.compose.foundation.layout.Box(androidx.compose.ui.Modifier.fillMaxSize().background(androidx.compose.ui.graphics.Color.White)
        .windowInsetsPadding(androidx.compose.foundation.layout.WindowInsets.safeDrawing.only(
            androidx.compose.foundation.layout.WindowInsetsSides.Bottom + androidx.compose.foundation.layout.WindowInsetsSides.Horizontal))) {
    val firstScreens: NavGraphBuilder.() -> Unit = {
        composable(R.WELCOME) {
            WelcomeScreen(
                onLoggedIn = { signedIn(it); nav.goHome(it) },
                onCreateProfile = { nav.navigate(R.ROLE) },
                onForgotPin = { nav.navigate(R.FORGOT) },
                onResumeSignup = { role -> nav.navigate("register/${role.name}") },
            )
        }
        composable(R.ROLE) { RoleSelectScreen(onBack = { nav.popBackStack() }, onContinue = { nav.navigate("register/${it.name}") }) }
        composable(R.REGISTER) { e ->
            val role = Role.from(e.arguments?.getString("role"))
            RegistrationWizard(role, onExit = { nav.popBackStack() }, onRegistered = { u ->
                signedIn(u); nav.navigate(if (u.role == Role.BUYER) R.REG_DONE else portalFor(u)) { popUpTo(R.WELCOME) }
                // A new restaurant seller continues straight into the restaurant details, pre-filled from sign-up.
                if (app.restaurantPrefill.value != null) nav.navigate(R.RESTAURANT)
                app.nextAfterSignup.value?.let { r -> app.nextAfterSignup.value = null; nav.navigate(r) }
            })
        }
        composable(R.REG_DONE) { AccountCreatedScreen(onStart = { app.session.value?.let { nav.goHome(it) } }) }
        composable(R.FORGOT) { ForgotPinScreen(onBack = { nav.popBackStack() }, onDone = { nav.popBackStack() }) }
        composable(R.PENDING) { PendingScreen(onLogout = { nav.navigate(R.WELCOME) { popUpTo(0) } }, onDraftListing = { nav.navigate(R.ADD_LISTING) }, onUploadDocs = { nav.navigate("kycUpload") }) }
        composable("kycUpload") { KycUploadScreen(onBack = { nav.popBackStack() }) }

        composable(R.BUYER) {
            BuyerShell(nav = nav, onLogout = { nav.navigate(R.WELCOME) { popUpTo(0) } })
        }
        composable(R.SELLER) { SellerShell(nav = nav, onLogout = { nav.navigate(R.WELCOME) { popUpTo(0) } }) }
        composable(R.RIDER) { RiderShell(onLogout = { nav.navigate(R.WELCOME) { popUpTo(0) } }) }
        composable(R.AGENT) { AgentHomeScreen(onLogout = { nav.navigate(R.WELCOME) { popUpTo(0) } }, onAddListing = { nav.navigate(R.ADD_LISTING) }) }
    }
    val otherScreens: NavGraphBuilder.() -> Unit = {
        composable(R.CHECKOUT, arguments = listOf(androidx.navigation.navArgument("select") { nullable = true; defaultValue = null })) { e ->
            CheckoutScreen(e.arguments?.getString("listingId") ?: "", select = e.arguments?.getString("select"), onBack = { nav.popBackStack() },
            onPaid = { id -> nav.navigate("escrow/$id") { popUpTo(R.BUYER) } }) }
        composable(R.ESCROW) { e -> EscrowLockedScreen(e.arguments?.getString("orderId") ?: "", onTrack = { id -> nav.navigate("track/$id") { popUpTo(R.BUYER) } }) }
        composable(R.TRACK) { e -> TrackingScreen(e.arguments?.getString("orderId") ?: "", onBack = { nav.popBackStack() }) }
        composable(R.PARCEL) { ParcelsHome(onBack = { nav.popBackStack() }, onSend = { nav.navigate(R.PARCEL_SEND) }, onOpen = { nav.navigate("parcelTrack/$it") }) }
        composable(R.PARCEL_SEND) { SendParcelScreen(onBack = { nav.popBackStack() }, onBooked = { id -> nav.navigate("parcelTrack/$id") { popUpTo(R.PARCEL) } }) }
        composable(R.PARCEL_TRACK) { e -> ParcelDetailScreen(e.arguments?.getString("orderId") ?: "", onBack = { nav.popBackStack() }, onOpenCode = { nav.navigate("code/parcel/$it") }) }
        composable("account?r={r}", arguments = listOf(androidx.navigation.navArgument("r") { defaultValue = "support" })) { e ->
            selo.Nachipa01.ui.screens.account.AccountHost(e.arguments?.getString("r") ?: "support") { nav.popBackStack() } }
        composable("shops") { ShopsMapScreen(onBack = { nav.popBackStack() }, onOpenShop = { nav.navigate("shop/$it") }) }
        composable("shop/{sellerUid}") { e -> selo.Nachipa01.ui.screens.shop.ShopScreen(e.arguments?.getString("sellerUid") ?: "") { nav.popBackStack() } }
        composable("marketing") { selo.Nachipa01.ui.screens.seller.MarketingCentreScreen({ nav.popBackStack() }, onAdGenerator = { nav.navigate("adgen") }) }
        composable("adgen") { selo.Nachipa01.ui.screens.seller.AdGeneratorScreen { nav.popBackStack() } }
        composable("report") { selo.Nachipa01.ui.screens.account.PerformanceReportScreen(null) { nav.popBackStack() } }
        composable("report/{month}") { e -> selo.Nachipa01.ui.screens.account.PerformanceReportScreen(e.arguments?.getString("month")) { nav.popBackStack() } }
        composable("legal/{doc}") { e -> selo.Nachipa01.ui.screens.account.LegalScreen(e.arguments?.getString("doc")) { nav.popBackStack() } }
        composable("adstudio/{id}") { e -> selo.Nachipa01.ui.screens.seller.AdStudioScreen(e.arguments?.getString("id") ?: "") { nav.popBackStack() } }
        composable("realad/{id}") { e -> selo.Nachipa01.ui.screens.seller.RealisticAdScreen(e.arguments?.getString("id") ?: "") { nav.popBackStack() } }
        composable("fashionPreviews/{id}") { e -> selo.Nachipa01.ui.screens.seller.FashionPreviewsScreen(e.arguments?.getString("id") ?: "") { nav.popBackStack() } }
        composable("agency") { selo.Nachipa01.ui.screens.agent.AgencyScreen(false) { nav.popBackStack() } }
        composable("agencySales") { selo.Nachipa01.ui.screens.agent.AgencyScreen(true) { nav.popBackStack() } }
        composable("sellerProfiles") { selo.Nachipa01.ui.screens.seller.SellerProfilesScreen { nav.popBackStack() } }
        composable("bluetick") { selo.Nachipa01.ui.screens.seller.BlueTickScreen { nav.popBackStack() } }
        composable("growth") { selo.Nachipa01.ui.screens.account.GrowthScreen { nav.popBackStack() } }
        composable("myPartner") { selo.Nachipa01.ui.screens.account.MyPartnerScreen { nav.popBackStack() } }
        composable("statement") { selo.Nachipa01.ui.payments.StatementScreen { nav.popBackStack() } }
        composable("receipts") { selo.Nachipa01.ui.screens.account.ReceiptsScreen(null) { nav.popBackStack() } }
        composable("receipt/{refId}") { e -> selo.Nachipa01.ui.screens.account.ReceiptsScreen(e.arguments?.getString("refId")) { nav.popBackStack() } }
        composable(R.CODE) { e -> DeliveryCodeScreen(e.arguments?.getString("kind") ?: "order", e.arguments?.getString("id") ?: "", onBack = { nav.popBackStack() }) }

        composable(R.PROMOTE) { e -> selo.Nachipa01.ui.screens.seller.PromoteScreen(e.arguments?.getString("listingId") ?: "", e.arguments?.getString("type") ?: "boost",
            onBack = { nav.popBackStack() }, onStarted = { id -> nav.navigate("promotion/$id") { popUpTo(R.SELLER) } }) }
        composable(R.PROMOTION) { e -> selo.Nachipa01.ui.screens.seller.PromotionStatusScreen(e.arguments?.getString("promoId") ?: "", onDone = { nav.popBackStack() }) }
        composable(R.RESTAURANT) { RestaurantHqScreen(onBack = { nav.popBackStack() }) }
        composable(R.ADD_LISTING) { AddListingScreen(onClose = { nav.popBackStack() }, onCamera = { nav.navigate(R.CAMERA) }, onProcess = { nav.navigate(R.AI) },
            onPhotos = { nav.navigate(R.PHOTOS) }) }
        composable(R.PHOTOS) { PhotoPickScreen(onBack = { nav.popBackStack() }, onDone = { nav.navigate(R.AI) }, onBackground = { nav.navigate(R.PHOTO_BG) }) }
        composable(R.PHOTO_BG) { PhotoBackgroundScreen(onBack = { nav.popBackStack() }) }
        composable(R.PREVIEW) { PreviewListingScreen(onBack = { if (!nav.popBackStack()) app.session.value?.let { nav.goHome(it) } },
            onPosted = { app.ok("Listing posted. It goes live after a quick automatic check."); app.session.value?.let { nav.goHome(it) } }) }
        composable("fashion") { selo.Nachipa01.ui.screens.buyer.FashionHubScreen({ nav.popBackStack() }) { id -> nav.navigate("listing/$id") } }
        composable(R.LISTING) { e -> selo.Nachipa01.ui.screens.discover.ListingDeepLinkScreen(e.arguments?.getString("id") ?: "",
            onBuy = { nav.navigate("checkout/${it.id}") }, onBack = { if (!nav.popBackStack()) app.session.value?.let { nav.goHome(it) } }) }
        composable(R.CAMERA) { CameraScreen(onBack = { nav.popBackStack() }, onDone = { nav.navigate(R.EDITOR) { popUpTo(R.CAMERA); launchSingleTop = true } }) }
        composable(R.EDITOR) { VideoEditorScreen(onBack = { nav.popBackStack() }, onRecordMore = { nav.popBackStack() }, onDone = { nav.navigate(R.AI) { popUpTo(R.ADD_LISTING) } }) }
        composable(R.AI) { AiProcessingScreen(onReady = { nav.navigate(R.REVIEW) { popUpTo(R.ADD_LISTING) } }, onFail = { nav.popBackStack() }) }
        composable(R.REVIEW) { ReviewListingScreen(onBack = { nav.popBackStack() }, onDone = {
            app.resetListingFlow(); app.session.value?.let { nav.goHome(it) } }, onPreview = { nav.navigate(R.PREVIEW) }) }

        composable("guardian") { selo.Nachipa01.ui.screens.safety.GuardianScreen { nav.popBackStack() } }
        composable("trips") { selo.Nachipa01.ui.screens.trips.TripsHome(onBack = { nav.popBackStack() }, onBook = { nav.navigate("tripBook") }, onOpen = { nav.navigate("trip/$it") }) }
        composable("tripBook") { selo.Nachipa01.ui.screens.trips.TripBookScreen(onBack = { nav.popBackStack() }, onBooked = { id -> nav.navigate("trip/$id") { popUpTo("trips") } }) }
        composable("trip/{id}") { e -> selo.Nachipa01.ui.screens.trips.TripScreen(e.arguments?.getString("id") ?: "", onHome = { if (!nav.popBackStack(R.BUYER, false)) nav.navigate(R.BUYER) }) { nav.popBackStack() } }
        composable("carpool") { selo.Nachipa01.ui.screens.trips.CarpoolHome(onBack = { nav.popBackStack() }, onOpen = { nav.navigate("carpool/$it") }) }
        composable("carpool/{id}") { e -> selo.Nachipa01.ui.screens.trips.CarpoolSeatScreen(e.arguments?.getString("id") ?: "") { nav.popBackStack() } }
        composable("riderCarpool") { selo.Nachipa01.ui.screens.trips.RiderCarpoolScreen { nav.popBackStack() } }
        // Automotive marketplace & car dealer module
        val go: (String) -> Unit = { r -> nav.navigate(r) }
        val back: () -> Unit = { nav.popBackStack() }
        composable("cars") { selo.Nachipa01.ui.screens.auto.CarsScreen(back, go) }
        composable("automotive") { selo.Nachipa01.ui.screens.auto.AutomotiveHubScreen(back, go) }
        composable("hire") { selo.Nachipa01.ui.screens.auto.HireSearchScreen(back, go) }
        composable("hireVehicle/{id}") { e -> selo.Nachipa01.ui.screens.auto.HireVehicleScreen(e.arguments?.getString("id") ?: "", back) { r -> nav.navigate(r) { popUpTo("hireVehicle/{id}") { inclusive = true } } } }
        composable("hireBookings/{as}") { e -> val who = e.arguments?.getString("as") ?: "customer"; if (who == "operator") selo.Nachipa01.ui.screens.auto.FleetGate(back, go) { selo.Nachipa01.ui.screens.auto.HireBookingsScreen(who, back, go) } else selo.Nachipa01.ui.screens.auto.HireBookingsScreen(who, back, go) }
        composable("hireBooking/{id}") { e -> selo.Nachipa01.ui.screens.auto.HireBookingScreen(e.arguments?.getString("id") ?: "", back, go) }
        composable("hireOperator") { selo.Nachipa01.ui.screens.auto.HireOperatorScreen(back, go) }
        composable("hireFleet") { selo.Nachipa01.ui.screens.auto.FleetGate(back, go) { selo.Nachipa01.ui.screens.auto.HireFleetScreen(back, go) } }
        composable("hireDashboard") { selo.Nachipa01.ui.screens.auto.FleetGate(back, go) { selo.Nachipa01.ui.screens.auto.HireDashboardScreen(back, go) } }
        composable("hireWalkIn") { selo.Nachipa01.ui.screens.auto.FleetGate(back, go) { selo.Nachipa01.ui.screens.auto.HireWalkInScreen(back) { r -> nav.navigate(r) { popUpTo("hireWalkIn") { inclusive = true } } } } }
        composable("hireVehicleManage/{id}") { e -> selo.Nachipa01.ui.screens.auto.FleetGate(back, go) { selo.Nachipa01.ui.screens.auto.HireVehicleManageScreen(e.arguments?.getString("id") ?: "", back) } }
        composable("hireTeam") { selo.Nachipa01.ui.screens.auto.FleetGate(back, go) { selo.Nachipa01.ui.screens.auto.HireTeamScreen(back) } }
        composable("hireProfit") { selo.Nachipa01.ui.screens.auto.FleetGate(back, go) { selo.Nachipa01.ui.screens.auto.HireProfitScreen(back) } }
        composable("hireAgreements") { selo.Nachipa01.ui.screens.auto.FleetGate(back, go) { selo.Nachipa01.ui.screens.auto.HireAgreementsScreen(back) } }
        composable("hireCorporate") { selo.Nachipa01.ui.screens.auto.HireCorporateScreen(back, go) }
        composable("hireAssistant") { selo.Nachipa01.ui.screens.auto.FleetGate(back, go) { selo.Nachipa01.ui.screens.auto.HireAssistantScreen(back, go) } }
        composable("services") { selo.Nachipa01.ui.screens.auto.ServicesHomeScreen(back, go) }
        composable("evStations") { selo.Nachipa01.ui.screens.auto.EvStationsScreen(back, go) }
        composable("evStationAdd") { selo.Nachipa01.ui.screens.auto.EvStationAddScreen(back) }
        composable("svcRoadside") { selo.Nachipa01.ui.screens.auto.ServiceRoadsideScreen(back) { r -> nav.navigate(r) { popUpTo("svcRoadside") { inclusive = true } } } }
        composable("svcProvider/{uid}") { e -> selo.Nachipa01.ui.screens.auto.ServiceProviderScreen(e.arguments?.getString("uid") ?: "", back, go) }
        composable("svcJobs/{as}") { e -> selo.Nachipa01.ui.screens.auto.ServiceJobsScreen(e.arguments?.getString("as") ?: "customer", back, go) }
        composable("svcJob/{id}") { e -> selo.Nachipa01.ui.screens.auto.ServiceJobScreen(e.arguments?.getString("id") ?: "", back) }
        composable("svcProviderSetup") { selo.Nachipa01.ui.screens.auto.ServiceProviderSetupScreen(back, go) }
        composable("hireVehicleEdit/{id}") { e -> selo.Nachipa01.ui.screens.auto.FleetGate(back, go) { selo.Nachipa01.ui.screens.auto.HireVehicleEditScreen(e.arguments?.getString("id") ?: "new", back) { nav.popBackStack() } } }
        composable("car/{id}") { e -> selo.Nachipa01.ui.screens.auto.CarDetailScreen(e.arguments?.getString("id") ?: "", back, go) }
        composable("carThread/{key}") { e -> selo.Nachipa01.ui.screens.auto.CarThreadScreen(e.arguments?.getString("key") ?: "", back, go) }
        composable("carQuote/{id}") { e -> selo.Nachipa01.ui.screens.auto.CarQuoteScreen(e.arguments?.getString("id") ?: "", back) { r -> nav.navigate(r) { popUpTo("carQuote/{id}") { inclusive = true } } } }
        composable("carOrder/{id}") { e -> selo.Nachipa01.ui.screens.auto.CarOrderScreen(e.arguments?.getString("id") ?: "", back, go) }
        composable("carGarage") { selo.Nachipa01.ui.screens.auto.CarGarageScreen(back, go) }
        composable("carRequest") { selo.Nachipa01.ui.screens.auto.CarRequestScreen(back, go) }
        composable("carCompare") { selo.Nachipa01.ui.screens.auto.CarCompareScreen(back, go) }
        composable("carProtection") { selo.Nachipa01.ui.screens.auto.BuyerProtectionScreen(back) }
        composable("dealer/{uid}") { e -> selo.Nachipa01.ui.screens.auto.DealerPublicScreen(e.arguments?.getString("uid") ?: "", back, go) }
        composable("sellerType") { selo.Nachipa01.ui.screens.auto.SellerTypeScreen(back, go) }
        composable("dealerOnboard/{kind}") { e -> selo.Nachipa01.ui.screens.auto.DealerOnboardScreen(e.arguments?.getString("kind") ?: "", back) { r -> nav.navigate(r) { popUpTo("dealerOnboard/{kind}") { inclusive = true } } } }
        composable("dealerHome") { selo.Nachipa01.ui.screens.auto.DealerHomeScreen(back, go) }
        composable("dealerVehicle/{id}") { e -> selo.Nachipa01.ui.screens.auto.AddVehicleScreen(e.arguments?.getString("id") ?: "new", back) { r -> nav.navigate(r) { popUpTo("dealerVehicle/{id}") { inclusive = true } } } }
        // Real estate: buyers (swipe feed, search, detail, offers, deals, rentals) and the Real Estate seller on the same profile
        composable("market") { selo.Nachipa01.ui.screens.market.MarketFeedScreen(open = go, onBack = back) }
        composable("market/{segment}") { e -> selo.Nachipa01.ui.screens.market.MarketFeedScreen(open = go, onBack = back, startSegment = e.arguments?.getString("segment") ?: "ALL") }
        composable("property") { selo.Nachipa01.ui.screens.property.PropertyFeedScreen(back, go) }
        composable("propertySearch") { selo.Nachipa01.ui.screens.property.PropertySearchScreen(back, go) }
        composable("property/{id}") { e -> selo.Nachipa01.ui.screens.property.PropertyDetailScreen(e.arguments?.getString("id") ?: "", back, go) }
        composable("propertyOfferNew/{id}?buy={buy}", arguments = listOf(androidx.navigation.navArgument("buy") { defaultValue = "0" })) { e ->
            selo.Nachipa01.ui.screens.property.PropertyOfferNewScreen(e.arguments?.getString("id") ?: "", e.arguments?.getString("buy") == "1", back) { r -> nav.navigate(r) { popUpTo("propertyOfferNew/{id}?buy={buy}") { inclusive = true } } } }
        composable("propertyOffer/{id}") { e -> selo.Nachipa01.ui.screens.property.PropertyOfferScreen(e.arguments?.getString("id") ?: "", back, go) }
        composable("propertyDeal/{id}") { e -> selo.Nachipa01.ui.screens.property.PropertyDealScreen(e.arguments?.getString("id") ?: "", back, go) }
        composable("propertyApply/{id}") { e -> selo.Nachipa01.ui.screens.property.PropertyApplyScreen(e.arguments?.getString("id") ?: "", back) { r -> nav.navigate(r) { popUpTo("propertyApply/{id}") { inclusive = true } } } }
        composable("propertyCompare/{ids}") { e -> selo.Nachipa01.ui.screens.property.PropertyCompareScreen(e.arguments?.getString("ids") ?: "", back, go) }
        composable("propertyMap/{id}?aerial={aerial}", arguments = listOf(androidx.navigation.navArgument("aerial") { defaultValue = "0" })) { e ->
            selo.Nachipa01.ui.screens.property.PropertyMapScreen(e.arguments?.getString("id") ?: "", e.arguments?.getString("aerial") == "1", back, go) }
        composable("propertyDirections/{id}") { e -> selo.Nachipa01.ui.screens.property.PropertyDirectionsScreen(e.arguments?.getString("id") ?: "", back) }
        composable("propertyMine") { selo.Nachipa01.ui.screens.property.PropertyMineScreen(back, go) }
        composable("propertyThread/{id}") { e -> selo.Nachipa01.ui.screens.property.PropertyThreadScreen(e.arguments?.getString("id"), null, back, go) }
        composable("propertyThreadNew/{listingId}") { e -> selo.Nachipa01.ui.screens.property.PropertyThreadScreen(null, e.arguments?.getString("listingId"), back, go) }
        composable("propertySellerPublic/{uid}") { e -> selo.Nachipa01.ui.screens.property.PropertySellerPublicScreen(e.arguments?.getString("uid") ?: "", back, go) }
        composable("propertySetup") { selo.Nachipa01.ui.screens.property.PropertySellerSetupScreen(back, go) }
        composable("propertySeller/{tab}") { e -> selo.Nachipa01.ui.screens.property.PropertySellerScreen(e.arguments?.getString("tab") ?: "home", back, go) }
        composable("propertyEdit/{id}?photos={photos}", arguments = listOf(androidx.navigation.navArgument("photos") { defaultValue = "0" })) { e ->
            selo.Nachipa01.ui.screens.property.PropertyEditScreen(e.arguments?.getString("id") ?: "new", back, { r ->
                nav.navigate(r) { popUpTo("propertyEdit/{id}?photos={photos}") { inclusive = true } } }, atPhotos = e.arguments?.getString("photos") == "1") }
        composable("propertySellerListing/{id}") { e -> selo.Nachipa01.ui.screens.property.PropertySellerListingScreen(e.arguments?.getString("id") ?: "", back, go) }
        composable("propertyGrowth") { selo.Nachipa01.ui.screens.property.PropertyGrowthScreen(back, go) }
        composable("riderTrips") { selo.Nachipa01.ui.screens.trips.RiderTripsScreen { nav.popBackStack() } }
    }
    val first = start
    if (first != null) {
        val graph = remember(first) { nav.createGraph(first) { firstScreens(); if (reopened) otherScreens() } }
        val others = remember(first) { if (reopened) null else app.viewModelScope.async(Dispatchers.Default, kotlinx.coroutines.CoroutineStart.LAZY) { nav.createGraph(R.WELCOME, "others") { otherScreens() } } }
        fun addOthers(g: NavGraph?) { if (!ready) { if (g != null) graph.addAll(g); ready = true } }
        LaunchedEffect(first) { repeat(2) { androidx.compose.runtime.withFrameNanos { } }; addOthers(others?.await()) }   // after the first screen is up
        // A tap in the instant before they are added waits for them, so no button can lead to a screen that isn't there yet.
        val firstTap = if (ready) androidx.compose.ui.Modifier else androidx.compose.ui.Modifier.pointerInput(first) {
            awaitPointerEventScope { awaitPointerEvent(PointerEventPass.Initial); if (!ready) addOthers(others?.let { o -> kotlinx.coroutines.runBlocking { o.await() } }) }
        }
        androidx.compose.foundation.layout.Box(androidx.compose.ui.Modifier.fillMaxSize().then(firstTap)) { NavHost(nav, graph) }
        androidx.activity.compose.ReportDrawn()
        LaunchedEffect(first) { repeat(2) { androidx.compose.runtime.withFrameNanos { } }; selo.Nachipa01.StartupTimer.usable() }
    }
    selo.Nachipa01.ui.screens.safety.GuardianHeartbeat()
    ToastHost()
    OfflineBanner()
    }
}

/** Shown while there is no connection: products already loaded stay browsable (OfflineCatalog). */
@Composable
private fun androidx.compose.foundation.layout.BoxScope.OfflineBanner() {
    val off by selo.Nachipa01.data.repo.OfflineCatalog.offline.collectAsState()
    if (!off) return
    val n = selo.Nachipa01.data.repo.OfflineCatalog.count()
    androidx.compose.material3.Text(if (n > 0) "You're offline · showing $n products you've already seen" else "You're offline · check your connection",
        color = androidx.compose.ui.graphics.Color.White, fontSize = 12.sp, fontWeight = androidx.compose.ui.text.font.FontWeight.Bold,
        modifier = androidx.compose.ui.Modifier.align(androidx.compose.ui.Alignment.TopCenter).statusBarsPadding().padding(top = 64.dp)
            .background(selo.Nachipa01.ui.theme.Selo.Ink.copy(alpha = .88f), androidx.compose.foundation.shape.RoundedCornerShape(50)).padding(horizontal = 14.dp, vertical = 7.dp))
}

/** App-wide confirmation toast (e.g. "Added to cart · 3 items") shown without leaving the page. */
@Composable
private fun androidx.compose.foundation.layout.BoxScope.ToastHost() {
    val app = LocalAppState.current
    val msg = app.toast.value ?: return
    val kind = app.toastKind.value
    LaunchedEffect(msg, kind) { kotlinx.coroutines.delay(if (kind == "error") 4_500 else 2_600); if (app.toast.value == msg) { app.toast.value = null; app.toastKind.value = "info" } }
    val bg = when (kind) { "ok" -> selo.Nachipa01.ui.theme.Selo.GreenDark; "error" -> selo.Nachipa01.ui.theme.Selo.Red; else -> selo.Nachipa01.ui.theme.Selo.Ink }
    androidx.compose.foundation.layout.Row(androidx.compose.ui.Modifier.align(androidx.compose.ui.Alignment.BottomCenter).navigationBarsPadding()
        .padding(bottom = 96.dp, start = 20.dp, end = 20.dp).background(bg, androidx.compose.foundation.shape.RoundedCornerShape(12.dp))
        .clickable { app.toast.value = null }.padding(horizontal = 14.dp, vertical = 12.dp), verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
        androidx.compose.material3.Icon(when (kind) { "ok" -> androidx.compose.material.icons.Icons.Outlined.CheckCircle; "error" -> androidx.compose.material.icons.Icons.Outlined.ErrorOutline
            else -> androidx.compose.material.icons.Icons.Outlined.Info }, null, tint = androidx.compose.ui.graphics.Color.White, modifier = androidx.compose.ui.Modifier.size(20.dp))
        androidx.compose.material3.Text("  $msg", color = androidx.compose.ui.graphics.Color.White, fontWeight = androidx.compose.ui.text.font.FontWeight.SemiBold)
    }
}
