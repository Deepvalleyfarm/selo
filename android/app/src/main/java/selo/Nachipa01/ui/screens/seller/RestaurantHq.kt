package selo.Nachipa01.ui.screens.seller

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.Storefront
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import selo.Nachipa01.data.repo.DomainCheck
import selo.Nachipa01.data.repo.RestaurantMine
import selo.Nachipa01.domain.RestaurantForm
import selo.Nachipa01.domain.RestaurantForm.State
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.components.*
import selo.Nachipa01.ui.theme.Selo

/**
 * Restaurant headquarters (Phase 2) inside the seller app: apply as a restaurant (independent or corporate group),
 * see the review status, the headquarters address once approved, and accept staff invitations.
 * The full web headquarters (orders, kitchen display, menus, staff) arrives in Phase 3.
 */
@Composable
fun RestaurantHqScreen(onBack: () -> Unit) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    var mine by remember { mutableStateOf<RestaurantMine?>(null) }
    var loadError by remember { mutableStateOf<String?>(null) }
    var editing by remember { mutableStateOf(false) }
    suspend fun load() { runCatching { app.backend.restaurantMine() }.onSuccess { mine = it; loadError = null }.onFailure { loadError = it.message } }
    LaunchedEffect(Unit) { load(); if (app.restaurantPrefill.value != null && mine?.orgs.isNullOrEmpty()) editing = true }
    val owned = mine?.orgs?.firstOrNull { it.role == "owner" }
    Column(Modifier.fillMaxSize()) {
        SeloHeader("Restaurant headquarters", if (editing) "Tell us about your restaurant" else "Restaurants, brands and branches", onBack = { if (editing && owned != null) editing = false else onBack() })
        FormColumn {
            when {
                mine == null && loadError == null -> Row(verticalAlignment = Alignment.CenterVertically) { CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp, color = Selo.Red); Text("  Loading…") }
                loadError != null -> { ErrorText(loadError); OutlineButton("Try again") { scope.launch { load() } } }
                editing -> ApplicationForm(app.restaurantPrefill.value ?: State(contactPhone = app.session.value?.msisdn ?: "", city = app.session.value?.area ?: "")) {
                    app.restaurantPrefill.value = null; editing = false; scope.launch { load() } }
                else -> {
                    mine!!.invites.forEach { inv ->
                        SeloCard {
                            Text("${inv.orgName} invited you", fontWeight = FontWeight.Bold)
                            Sub("Role: ${inv.role.replace('_', ' ')}. Accepting gives you access to this restaurant's headquarters.")
                            var busy by remember { mutableStateOf(false) }
                            PrimaryButton("Accept invitation", loading = busy) {
                                busy = true
                                scope.launch { runCatching { app.backend.staffAccept(inv.inviteId) }.onSuccess { app.ok("You joined ${inv.orgName}"); load() }.onFailure { app.fail(it.message ?: "Couldn't accept.") }; busy = false }
                            }
                        }
                    }
                    if (mine!!.orgs.isEmpty()) {
                        SeloCard {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Icon(Icons.Outlined.Storefront, null, tint = Selo.Red); Spacer(Modifier.width(8.dp)); H("Run a restaurant on SeloNaChipa", 15) }
                            Sub("Independent restaurants and restaurant groups get their own headquarters address, live orders, kitchen display, branches, staff accounts and reconciliation. Your shop, listings and orders stay as they are.")
                        }
                        PrimaryButton("Register my restaurant") { editing = true }
                    }
                    mine!!.orgs.forEach { o ->
                        SeloCard {
                            Text(o.name, fontWeight = FontWeight.ExtraBold, fontSize = 17.sp)
                            Sub("Your role: ${o.role.replace('_', ' ')}")
                            Spacer(Modifier.height(6.dp))
                            when (o.status) {
                                "pending_review" -> NoteBox("Under review. We check your details and set your contract rates, then send you your headquarters address${o.proposedSlug?.let { " ($it.selonachipa.com)" } ?: ""}.", Tone.INFO)
                                "active" -> {
                                    NoteBox("Approved. Your headquarters address:", Tone.OK, Icons.Outlined.CheckCircle)
                                    o.hqUrl?.let { Text(it.removePrefix("https://"), fontWeight = FontWeight.Bold, color = Selo.Red, fontSize = 16.sp) }
                                    Sub("The web headquarters (live orders, kitchen display, menus, branches and staff) opens in the next release. Keep listing and selling in this app meanwhile.")
                                }
                                "rejected" -> {
                                    NoteBox("Not approved: ${o.reviewNote ?: "see the message we sent you."}", Tone.WARN)
                                    if (o.role == "owner") OutlineButton("Edit and resubmit") { editing = true }
                                }
                                "suspended" -> NoteBox("This restaurant's headquarters is suspended. Contact SeloNaChipa support.", Tone.WARN)
                            }
                        }
                    }
                }
            }
            Spacer(Modifier.height(24.dp))
        }
    }
}

@Composable
private fun ApplicationForm(start: State, onSubmitted: () -> Unit) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    var s by remember { mutableStateOf(start) }
    var check by remember { mutableStateOf<DomainCheck?>(null) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val slug = s.slug.ifBlank { RestaurantForm.slugify(s.brandName) }
    // Check the headquarters name as they type (debounced).
    LaunchedEffect(slug) {
        check = null
        if (slug.length < 3 || RestaurantForm.slugProblem(slug) != null) return@LaunchedEffect
        delay(500); check = runCatching { app.backend.domainCheck(slug, s.city) }.getOrNull()
    }

    H("Business structure", 14)
    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        SeloChip("Independent restaurant", s.ownership == "independent") { s = s.copy(ownership = "independent") }
        SeloChip("Corporate group", s.ownership == "corporate") { s = s.copy(ownership = "corporate") }
    }
    Sub(if (s.ownership == "corporate") "One registration for several brands and branches, with head-office control and branch managers."
        else "One restaurant brand with one or more outlets. You can invite staff once approved.")
    SeloField("Restaurant brand name *", s.brandName, { s = s.copy(brandName = it.take(80)) }, placeholder = "e.g. Crunchy King")
    SeloField("Registered business name *", s.registeredName, { s = s.copy(registeredName = it.take(120)) }, placeholder = "As on the PACRA certificate")
    SeloField(if (s.ownership == "corporate") "PACRA registration number *" else "PACRA registration number (if registered)", s.pacraNumber, { s = s.copy(pacraNumber = it.uppercase().take(30)) }, keyboard = KeyboardType.Ascii)
    SeloField("TPIN (optional)", s.tpin, { s = s.copy(tpin = it.filter(Char::isDigit).take(10)) }, keyboard = KeyboardType.Number,
        error = if (s.tpin.isNotEmpty() && s.tpin.length < 10) "TPIN must be exactly 10 digits." else null)
    H("Category", 14)
    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        RestaurantForm.CATEGORIES.forEach { c -> SeloChip(c, s.category == c) { s = s.copy(category = c) } }
    }
    H("Contact and location", 14)
    SeloField("Contact phone *", s.contactPhone, { s = s.copy(contactPhone = it) }, keyboard = KeyboardType.Phone)
    SeloField("Email (optional)", s.email, { s = s.copy(email = it.trim().take(120)) }, keyboard = KeyboardType.Email)
    SeloField("Physical address *", s.address, { s = s.copy(address = it.take(200)) }, placeholder = "Plot, street, area")
    SeloField("Town *", s.city, { s = s.copy(city = it.take(60)) }, placeholder = "e.g. Lusaka")
    SeloField("First branch name", s.branchName, { s = s.copy(branchName = it.take(60)) }, placeholder = "e.g. Lusaka CBD")
    H("Brand colour", 14)
    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        RestaurantForm.COLOURS.forEach { hex ->
            val c = Color(android.graphics.Color.parseColor(hex))
            Box(Modifier.size(34.dp).background(c, CircleShape).border(if (s.colour == hex) 3.dp else 0.dp, Selo.Ink, CircleShape).clickable { s = s.copy(colour = hex) })
        }
    }
    H("Service and opening hours", 14)
    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        SeloChip("Delivery", s.delivery) { s = s.copy(delivery = !s.delivery) }
        SeloChip("Collection", s.collection) { s = s.copy(collection = !s.collection) }
    }
    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        RestaurantForm.DAYS.forEach { d -> SeloChip(RestaurantForm.DAY_LABELS.getValue(d), d in s.days) { s = s.copy(days = if (d in s.days) s.days - d else s.days + d) } }
    }
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        SeloField("Opens (HH:MM)", s.open, { s = s.copy(open = it.take(5)) }, Modifier.weight(1f), keyboard = KeyboardType.Number)
        SeloField("Closes (HH:MM)", s.close, { s = s.copy(close = it.take(5)) }, Modifier.weight(1f), keyboard = KeyboardType.Number)
    }
    Sub("Different hours per branch or day can be set in your headquarters later.")
    H("Headquarters address", 14)
    SeloField("Name", slug, { s = s.copy(slug = it.lowercase().filter { c -> c.isLetterOrDigit() || c == '-' }.take(40)) })
    val c = check
    when {
        RestaurantForm.slugProblem(slug) != null && slug.isNotEmpty() -> Text(RestaurantForm.slugProblem(slug)!!, color = Selo.Red, fontSize = 13.sp)
        c == null -> Sub("$slug.selonachipa.com")
        c.available -> Text("✓ ${c.host} is available", color = Selo.GreenDark, fontWeight = FontWeight.Bold, fontSize = 13.sp)
        else -> Column {
            Text("${c.problem ?: "Not available."}", color = Selo.Red, fontSize = 13.sp)
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) { c.suggestions.forEach { alt -> SeloChip(alt, false) { s = s.copy(slug = alt) } } }
        }
    }
    Sub("The name is confirmed when we approve your restaurant.")
    NoteBox("Your existing shop, listings and orders stay as they are. Payments stay on mobile money; your contract rates are agreed with SeloNaChipa before approval.", Tone.INFO)
    ErrorText(error)
    val problem = RestaurantForm.problem(s.copy(slug = slug))
    PrimaryButton("Submit for review", loading = busy, enabled = problem == null && c?.available != false, whyDisabled = problem ?: "Choose an available headquarters name.") {
        busy = true; error = null
        scope.launch {
            runCatching { app.backend.restaurantApply(RestaurantForm.payload(s.copy(slug = slug))) }
                .onSuccess { app.ok("Submitted. We'll review it and let you know."); onSubmitted() }
                .onFailure { error = it.message ?: "Couldn't submit. Check your connection and try again." }
            busy = false
        }
    }
}
