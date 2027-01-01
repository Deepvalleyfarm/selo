package selo.Nachipa01.ui.screens.rider

import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import selo.Nachipa01.data.model.*
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.theme.Selo

/**
 * Rider app after login (PRD 6). One-handed, minimum reading: going Online is the first thing on screen.
 * A job offer interrupts any screen; an active delivery replaces Home until it is done.
 * [initialTab]/[initialScreen] exist so screenshot tests can open a specific module.
 */
@Composable
fun RiderShell(initialTab: String = "home", initialScreen: String? = null, initialOnline: Boolean = false, initialNavigating: Boolean = false, onLogout: () -> Unit) {
    val app = LocalAppState.current
    var tab by rememberSaveable { mutableStateOf(initialTab) }
    var screen by rememberSaveable { mutableStateOf(initialScreen) }
    var navigating by rememberSaveable { mutableStateOf(initialNavigating) }
    val stats by remember { app.backend.riderStats() }.collectAsState(RiderStats(0, 0, 0, 100, 0, 0, 0, "Starter"))
    val profile by remember { app.backend.riderProfile() }.collectAsState(null)
    val jobs by remember { app.backend.availableJobs() }.collectAsState(emptyList())
    val active by remember { app.backend.riderActiveJobs() }.collectAsState(emptyList())
    var online by rememberSaveable { mutableStateOf(initialOnline) }
    // The server's state wins: a rider who went online stays online after leaving this screen or closing the app.
    val serverOnline by remember { app.backend.riderOnline() }.collectAsState(null)
    LaunchedEffect(serverOnline) { serverOnline?.let { online = it } }
    var handled by remember { mutableStateOf(setOf<String>()) }
    val rc = rememberRouteController(active, profile?.vehicle ?: "Motorbike")
    // GPS every 30 s while online or on a delivery: geofence source of truth + live tracking for senders and receivers (§6, §9.1)
    // SeloNav: while on a job, the path driven (a point every ~15 m) goes up with each ping so the platform learns the
    // streets riders really use — its own map and travel times, independent of Google.
    val trail = remember { mutableListOf<Triple<Double, Double, Long>>() }
    LaunchedEffect(active.isNotEmpty()) {
        while (active.isNotEmpty()) {
            rc.position?.let { p -> val last = trail.lastOrNull()
                if (last == null || selo.Nachipa01.domain.route.Geo.km(selo.Nachipa01.domain.route.LatLng(last.first, last.second), p) * 1000 >= 15)
                    synchronized(trail) { trail.add(Triple(p.lat, p.lng, System.currentTimeMillis())); if (trail.size > 400) trail.removeAt(0) } }
            kotlinx.coroutines.delay(3_000)
        }
    }
    LaunchedEffect(online, active.isNotEmpty()) {
        while (online || active.isNotEmpty()) {
            rc.position?.let { val sent = synchronized(trail) { trail.toList().also { trail.clear() } }
                runCatching { app.backend.pingLocation(it.lat, it.lng, null, if (active.isNotEmpty()) sent else emptyList()) }
                    .onFailure { synchronized(trail) { if (trail.size < 300) trail.addAll(0, sent) } } }
            kotlinx.coroutines.delay(30_000)
        }
    }
    val offer = if (online) jobs.firstOrNull { it.id !in handled && active.none { a -> a.id == it.id } } else null
    // The Selo ring while a job offer is waiting for an answer.
    val ctx = androidx.compose.ui.platform.LocalContext.current
    LaunchedEffect(offer?.id) { if (offer != null) selo.Nachipa01.push.JobRing.start(ctx) else selo.Nachipa01.push.JobRing.stop() }
    androidx.compose.runtime.DisposableEffect(Unit) { onDispose { selo.Nachipa01.push.JobRing.stop() } }
    // Online (or carrying a job): keep running in the background — location keeps going when the app is minimised.
    LaunchedEffect(online, active.isNotEmpty()) {
        if (online || active.isNotEmpty()) selo.Nachipa01.push.RiderOnlineService.start(ctx) else selo.Nachipa01.push.RiderOnlineService.stop(ctx)
    }

    // Notification deep links (busy-zone alert → demand map)
    val screenRequest = app.riderScreenRequest.value
    LaunchedEffect(screenRequest) { if (screenRequest != null) { screen = screenRequest; navigating = false; app.riderScreenRequest.value = null } }

    BackHandler(enabled = screen != null || navigating) { if (navigating) navigating = false else screen = null }

    Box(Modifier.fillMaxSize().background(Selo.Surface)) {
        // The tab bar is fixed: always on screen (also during navigation and job offers), same position and height everywhere.
        Scaffold(bottomBar = { RiderTabBar(tab, active.size + (if (offer != null) 1 else 0)) { tab = it; screen = null; navigating = false } },
            containerColor = Selo.Surface) { pad ->
            Box(Modifier.padding(bottom = pad.calculateBottomPadding()).fillMaxSize()) {
                val s = screen
                when {
                    navigating && active.isNotEmpty() -> NavigationScreen(active, profile, rc, onExit = { navigating = false })
                    s != null -> MoreScreens(s, profile, stats, open = { screen = it }, back = { screen = null }, onLogout = onLogout)
                    tab == "home" && active.isNotEmpty() -> ActiveDeliveryScreen(active, profile, rc, onNavigate = { navigating = true })
                    tab == "home" -> RiderHome(profile, stats, online, onToggle = { on ->
                        online = on; if (!on) handled = emptySet()
                    }, openDelivery = { screen = "delivery:$it" })
                    tab == "jobs" -> RiderJobs(active, online, openDelivery = { screen = "delivery:$it" }, openActive = { tab = "home" })
                    tab == "earnings" -> RiderEarnings(profile, stats, open = { screen = it })
                    tab == "fund" -> RiderFund(stats, open = { screen = it })
                    else -> MoreMenu(profile, open = { screen = it }, onLogout = onLogout)
                }
                // Job offers appear above the content but never cover the tab bar.
                offer?.let { o ->
                    DispatchOverlay(o, active, profile, rc, onDone = { accepted -> handled = handled + o.id; if (accepted) { tab = "home"; screen = null } })
                }
            }
        }
    }
}

/* =================================================================== HOME (6.3) */

@Composable
fun RiderHome(profile: RiderProfile?, stats: RiderStats, online: Boolean, onToggle: (Boolean) -> Unit, openDelivery: (String) -> Unit) {
    val app = LocalAppState.current
    val history by app.backend.riderHistory().collectAsState(emptyList())
    val u = app.session.value
    val scope = rememberCoroutineScope()
    var toggleError by remember { mutableStateOf<String?>(null) }
    Column(Modifier.fillMaxSize()) {
        Surface(color = Color.White, shadowElevation = 2.dp) {
            Row(Modifier.fillMaxWidth().statusBarsPadding().padding(horizontal = 16.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(profile?.fullName ?: u?.fullName ?: "", fontSize = 16.sp, fontWeight = FontWeight.Bold)
                    Text(profile?.zoneName?.ifBlank { null } ?: u?.area ?: "", fontSize = 14.sp, color = Selo.Mute)
                }
                Text(profile?.vehicle ?: u?.vehicle ?: "", fontSize = 12.sp, color = Selo.Mute)
            }
        }
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            OnlineToggle(online) { on ->
                onToggle(on); toggleError = null
                scope.launch { runCatching { app.backend.setOnline(on) }.onFailure { onToggle(!on); toggleError = it.message } }
            }
            toggleError?.let { Text(it, color = Selo.Red, fontSize = 12.sp) }
            JobAlertSetup()
            Row(Modifier.fillMaxWidth().background(Color.White, RoundedCornerShape(14.dp)).clickable { app.riderScreenRequest.value = "demand" }.padding(14.dp),
                verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Outlined.Whatshot, null, tint = Selo.Coral)
                Column(Modifier.weight(1f).padding(start = 12.dp)) {
                    Text("Demand map", fontWeight = FontWeight.Bold)
                    Text("Where food, shop and parcel deliveries are waiting now", color = Selo.Mute, fontSize = 12.sp)
                }
                Icon(Icons.Outlined.ChevronRight, null, tint = Selo.Mute)
            }
            if (online) Text("You're in the dispatch pool for ${profile?.zoneName ?: "your zone"}. Job requests can arrive at any moment.", color = Selo.GreenDark, fontSize = 12.sp)
            else Text("Your position is hidden from dispatch. Go online to receive jobs.", color = Selo.Mute, fontSize = 12.sp)

            val weekTarget = profile?.weeklyTargetNgwee ?: 100_000
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                MiniStat(zmw(stats.todayNetNgwee), "Today's earnings", Modifier.weight(1f), Selo.Green, "${stats.todayDeliveries} deliveries")
                MiniStat(zmw(stats.weekNetNgwee), "This week", Modifier.weight(1f), Selo.Ink) {
                    LinearProgressIndicator({ (stats.weekNetNgwee / weekTarget.toFloat()).coerceIn(0f, 1f) }, Modifier.fillMaxWidth().padding(top = 4.dp).height(6.dp).clip(RoundedCornerShape(3.dp)),
                        color = Selo.Red, trackColor = Selo.Line)
                    Text("of ${zmw(weekTarget)} target", color = Selo.Mute, fontSize = 10.5.sp)
                }
            }
            TargetBonusCard(weekTarget, stats.weekNetNgwee)
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                val ar = stats.acceptanceRate
                MiniStat("$ar%", "Acceptance rate", Modifier.weight(1f), if (ar > 80) Selo.Green else if (ar >= 60) Selo.Amber else Selo.Red,
                    if (ar > 80) "Priority dispatch" else "Stay above 80%")
                MiniStat(zmw(stats.socialFundNgwee), "Social Fund", Modifier.weight(1f).border(1.5.dp, Selo.Purple.copy(.35f), RoundedCornerShape(14.dp)),
                    Selo.Purple, "Your ring-fenced fund")
            }
            Text("Today's deliveries", fontSize = 15.sp, fontWeight = FontWeight.ExtraBold)
            val dayStart = remember { java.util.Calendar.getInstance().apply { set(java.util.Calendar.HOUR_OF_DAY, 0); set(java.util.Calendar.MINUTE, 0) }.timeInMillis }
            val today = history.filter { it.at >= dayStart }
            if (today.isEmpty()) Text("No deliveries yet today.", color = Selo.Mute, fontSize = 13.sp)
            Column(Modifier.background(Color.White, RoundedCornerShape(14.dp))) {
                today.forEachIndexed { i, d ->
                    if (i > 0) HorizontalDivider(color = Selo.Line)
                    DeliveryRow(d, showDate = false) { openDelivery(d.orderId) }
                }
            }
        }
    }
}

/** PRD 6.3.1: 72 dp, 16 dp corners, the tap is the action, with a 2-second left-to-right colour sweep. */
@Composable
fun OnlineToggle(online: Boolean, onChange: (Boolean) -> Unit) {
    val sweep = remember { Animatable(1f) }
    var from by remember { mutableStateOf(if (online) Selo.Green else Selo.Grey) }
    val to = if (online) Selo.Green else Selo.Grey
    LaunchedEffect(online) { if (from != to) { sweep.snapTo(0f); sweep.animateTo(1f, tween(2000, easing = LinearEasing)); from = to } }
    Row(Modifier.fillMaxWidth().height(72.dp).clip(RoundedCornerShape(16.dp))
        .drawBehind { drawRect(from); drawRect(to, size = Size(size.width * sweep.value, size.height)) }
        .clickable { onChange(!online) }.padding(horizontal = 18.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(34.dp).background(Color.White.copy(alpha = if (online) .25f else 1f), CircleShape), contentAlignment = Alignment.Center) {
            Icon(if (online) Icons.Outlined.Check else Icons.Outlined.Close, null, tint = if (online) Color.White else Selo.Grey, modifier = Modifier.size(22.dp))
        }
        Spacer(Modifier.width(14.dp))
        Text(if (online) "ONLINE — accepting jobs" else "OFFLINE — not accepting jobs", color = Color.White, fontSize = 16.sp, fontWeight = FontWeight.ExtraBold, maxLines = 1, modifier = Modifier.weight(1f))
    }
}

@Composable
fun DeliveryRow(d: RiderDelivery, showDate: Boolean = true, onClick: () -> Unit) {
    Row(Modifier.fillMaxWidth().clickable(onClick = onClick).padding(horizontal = 14.dp, vertical = 11.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(d.orderId, fontSize = 12.sp, color = Selo.Mute)
            Text("${d.pickupArea} → ${d.dropArea}", fontSize = 14.sp, maxLines = 1)
        }
        Column(horizontalAlignment = Alignment.End) {
            Text(zmw(d.netNgwee), fontSize = 14.sp, fontWeight = FontWeight.Bold, color = Selo.Green)
            Text(if (showDate) java.text.SimpleDateFormat("d MMM, HH:mm", java.util.Locale.UK).format(java.util.Date(d.at)) else clock(d.at), fontSize = 12.sp, color = Selo.Mute)
        }
    }
}

/** Weekly Earnings Target bonus: target above K3,000 and reached → 20% of the platform's share of the week's deliveries. */
@Composable
fun TargetBonusCard(weekTarget: Long, weekNetNgwee: Long) {
    val app = LocalAppState.current
    var b by remember { mutableStateOf<selo.Nachipa01.data.model.TargetBonus?>(null) }
    LaunchedEffect(weekTarget, weekNetNgwee) { b = runCatching { app.backend.targetBonus(weekTarget, weekNetNgwee) }.getOrNull() }
    val x = b ?: return
    val (title, body, colour) = when {
        x.pct <= 0 -> return
        x.reached -> Triple("Target reached · bonus ${zmw(x.projectedNgwee)}", "Paid to your balance on Monday. Keep delivering — it grows with every job this week.", Selo.Green)
        x.eligible -> Triple("Target bonus: ${zmw(x.projectedNgwee)} so far", "Earn ${zmw(x.remainingNgwee ?: 0)} more by Sunday to unlock it (${x.pct}% of the platform's share of your deliveries).", Selo.Amber)
        else -> Triple("Unlock a ${x.pct}% weekly bonus", "Set a weekly target above ${zmw(x.minTargetNgwee)} in Settings and reach it.", Selo.Mute)
    }
    Column(Modifier.fillMaxWidth().background(Color.White, RoundedCornerShape(14.dp)).border(1.5.dp, colour.copy(.35f), RoundedCornerShape(14.dp)).padding(12.dp)) {
        Text(title, fontWeight = FontWeight.Bold, color = colour)
        Text(body, color = Selo.Mute, fontSize = 12.sp)
    }
}

/**
 * New jobs ring with the Selo ring and fill the screen. Android asks the rider to allow that once: over other apps
 * ("Display over other apps") and, on Android 14 and later, full screen on a locked phone. Shown until both are on.
 */
@Composable
fun JobAlertSetup() {
    val ctx = androidx.compose.ui.platform.LocalContext.current
    var tick by remember { mutableStateOf(0) }
    val owner = androidx.lifecycle.compose.LocalLifecycleOwner.current
    DisposableEffect(owner) {
        val o = androidx.lifecycle.LifecycleEventObserver { _, e -> if (e == androidx.lifecycle.Lifecycle.Event.ON_RESUME) tick++ }
        owner.lifecycle.addObserver(o); onDispose { owner.lifecycle.removeObserver(o) }
    }
    val overlay = remember(tick) { selo.Nachipa01.push.JobAlert.canOverlay(ctx) }
    val full = remember(tick) { selo.Nachipa01.push.JobAlert.canFullScreen(ctx) }
    if (overlay && full) return
    Column(Modifier.fillMaxWidth().background(Selo.RedTint, RoundedCornerShape(14.dp)).padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text("Don't miss a job", fontWeight = FontWeight.ExtraBold, color = Selo.Red)
        Text("New jobs ring with the Selo ring and pop up over your screen, even when you're in another app or the phone is locked. Allow it once:",
            fontSize = 12.sp, color = Selo.Ink)
        if (!overlay) androidx.compose.material3.Button({ runCatching { ctx.startActivity(selo.Nachipa01.push.JobAlert.overlaySettings(ctx)) } },
            Modifier.fillMaxWidth(), colors = androidx.compose.material3.ButtonDefaults.buttonColors(containerColor = Selo.Red)) { Text("Allow job alerts over other apps") }
        if (!full) androidx.compose.material3.Button({ runCatching { ctx.startActivity(selo.Nachipa01.push.JobAlert.fullScreenSettings(ctx)) } },
            Modifier.fillMaxWidth(), colors = androidx.compose.material3.ButtonDefaults.buttonColors(containerColor = Selo.Red)) { Text("Allow full-screen job alerts") }
    }
}
