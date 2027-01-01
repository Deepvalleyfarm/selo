package selo.Nachipa01.ui.screens.auth

import android.Manifest
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import selo.Nachipa01.data.model.Role
import selo.Nachipa01.data.model.SecurityQuestion
import selo.Nachipa01.data.model.SessionUser
import selo.Nachipa01.data.repo.QuestionAnswer
import selo.Nachipa01.data.repo.RegistrationRequest
import selo.Nachipa01.domain.Fees
import selo.Nachipa01.domain.SecurityQuestions
import selo.Nachipa01.domain.Validation
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.domain.Payout
import selo.Nachipa01.ui.components.*
import selo.Nachipa01.ui.theme.Selo

/** Everything the wizard collects; survives page changes. */
class RegState(val role: Role) {
    val text = mutableStateMapOf<String, String>()
    val chips = mutableStateMapOf<String, Set<String>>()
    val docs = mutableStateMapOf<String, Uri>()
    /** The 4 shuffled questions on offer, the ids picked (in order) and an answer per picked id. */
    val offered = mutableStateListOf<SecurityQuestion>()
    val questionIds = mutableStateListOf<String>()
    val answers = mutableStateMapOf<String, String>()
    var pin by mutableStateOf(""); var pinConfirm by mutableStateOf("")
    var biometric by mutableStateOf(true)
    var walletNetwork by mutableStateOf("Airtel Money")
    var walletHolder by mutableStateOf<String?>(null)
    val ticks = mutableStateMapOf<String, Boolean>()
    val hours = mutableStateMapOf<String, Boolean>().apply { listOf("Mon", "Tue", "Wed", "Thu", "Fri", "Sat").forEach { put(it, true) }; put("Sun", false) }
    operator fun get(k: String) = text[k] ?: ""
    fun set(k: String, v: String) { text[k] = v }
    fun toggle(group: String, v: String) { val s = chips[group] ?: emptySet(); chips[group] = if (v in s) s - v else s + v }
    fun msisdn() = Validation.normaliseMsisdn(this["mobile"])
    /** Set when the SMS code for [otpFor] was verified; changing the number afterwards needs a new code. */
    var otpToken by mutableStateOf<String?>(null); var otpFor by mutableStateOf<String?>(null); var otpAt = 0L
    /** Seller/agent application waiting for its fee (survives leaving the screen while the person approves the prompt). */
    var pendingRegId by mutableStateOf<String?>(null); var paymentFailed by mutableStateOf(false)
    /** Set by the wizard: moves to the next step as soon as the number is verified. */
    var afterOtp: () -> Unit = {}
    /** Set by the wizard: writes the draft to private storage right away (photo picks, ID type changes). */
    var saver: (() -> Unit)? = null
    fun autosave() { saver?.invoke() }
    /** Everything that should trigger an auto-save (read inside snapshotFlow). */
    fun fingerprint(): String = "${text.toMap()}|${chips.toMap()}|${docs.toMap()}|${questionIds.toList()}|$walletNetwork|$walletHolder|${ticks.toMap()}|${hours.toMap()}|$biometric|$otpToken"
}

/** One wizard screen = one or more numbered steps of the role's flow. */
internal class Page(val title: String, val from: Int, val to: Int, val validate: (RegState) -> String?, val body: @Composable (RegState) -> Unit)

private fun total(role: Role) = when (role) { Role.BUYER -> 6; Role.SELLER -> 9; Role.AGENT -> 8; Role.RIDER -> 11 }

@Composable
fun RegistrationWizard(role: Role, onExit: () -> Unit, onRegistered: (SessionUser) -> Unit, initialPage: Int = 0) {
    val app = LocalAppState.current
    val state = remember { RegState(role) }
    // Built-in bank first so the questions always show; Firestore wording replaces it once loaded.
    var bank by remember { mutableStateOf(SecurityQuestions.BANK) }
    LaunchedEffect(Unit) { bank = runCatching { app.backend.questionBank() }.getOrDefault(SecurityQuestions.BANK).ifEmpty { SecurityQuestions.BANK } }
    LaunchedEffect(bank) {
        if (state.offered.isEmpty()) state.offered.addAll(SecurityQuestions.offer(bank))
        else state.offered.replaceAll { q -> bank.firstOrNull { it.id == q.id } ?: q }
    }
    val pages = remember(bank) { pagesFor(role, bank) }
    var index by rememberSaveable { mutableIntStateOf(initialPage) }
    val ctx = LocalContext.current
    // Auto-save: restore an unfinished sign-up for this role, then save every change (debounced) and every page move.
    var restored by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(bank) {
        if (restored) return@LaunchedEffect
        restored = true
        RegDraft.restore(ctx, state, bank)?.let { saved ->
            // PIN and security answers are never stored: reopen at the security page if they are needed again.
            val sec = pages.indexOfFirst { it.title == "Security" }
            index = if (sec in 0 until saved && state.pin.isEmpty()) sec else saved.coerceIn(0, pages.lastIndex)
            if (state.otpToken != null && state.otpFor != null) app.backend.setPreAuth(state.otpFor, state.otpToken)
            app.info("Welcome back — we kept what you'd entered. Continue from step ${pages[index].from}.")
        }
    }
    LaunchedEffect(state) {
        state.saver = { RegDraft.save(ctx, state, index) }
        androidx.compose.runtime.snapshotFlow { state.fingerprint() to index }.collect { (_, i) -> kotlinx.coroutines.delay(400); if (restored) RegDraft.save(ctx, state, i) }
    }
    var error by remember { mutableStateOf<String?>(null) }
    var submitting by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val page = pages[index]
    val last = index == pages.lastIndex

    fun back() { error = null; if (index == 0) onExit() else index-- }
    BackHandler(onBack = ::back)

    fun next() {
        error = page.validate(state)
        if (error != null) { app.fail(error); return }
        if (!last) { index++; return }
        val msisdn = state.msisdn()!!
        submitting = "Submitting"
        scope.launch {
            runCatching {
                app.backend.register(RegistrationRequest(
                    role = role, msisdn = msisdn, pin = state.pin,
                    questions = state.questionIds.map { QuestionAnswer(it, state.answers[it].orEmpty()) },
                    profile = submittedText(state) + state.chips.filterKeys { it != "services" }.mapValues { it.value.toList() } +
                        mapOf("workingDays" to state.hours.filterValues { it }.keys.toList(), "biometric" to state.biometric,
                            "walletNetwork" to state.walletNetwork) +
                        (if (role == Role.RIDER) riderServicesOf(state) else emptyMap()),
                    payoutWallet = Validation.normaliseMsisdn(state["wallet"]),
                    referralCode = state["referral"].ifBlank { null },
                    kycDocs = licenceFromId(state, state.docs.filterKeys { k -> if (corporate(state)) k !in PERSONAL_DOCS else k !in CORPORATE_DOCS }), otpToken = state.otpToken,
                    pendingRegId = state.pendingRegId, retryPayment = state.paymentFailed,
                )) { submitting = it }
            }.onSuccess {
                RegDraft.clear(ctx)
                if (role == Role.SELLER && state["businessCategory"] == selo.Nachipa01.domain.RestaurantForm.RESTAURANT)
                    app.restaurantPrefill.value = selo.Nachipa01.domain.RestaurantForm.State(
                        ownership = if (corporate(state)) "corporate" else "independent", brandName = state["storeName"], registeredName = state["storeName"],
                        pacraNumber = state["regNumber"], tpin = state["tpin"], contactPhone = msisdn, address = state["address"].ifBlank { state["area"] },
                        city = state["district"], lat = state["lat"].toDoubleOrNull(), lng = state["lng"].toDoubleOrNull(), branchName = state["area"])
                // Car dealers and real estate sellers continue straight into their own setup.
                if (role == Role.SELLER) app.nextAfterSignup.value = selo.Nachipa01.domain.RestaurantForm.nextAfterSignup(state["businessCategory"], state["carKind"])
                onRegistered(it)
            }.onFailure { e ->
                when (e) {
                    is selo.Nachipa01.data.repo.RegistrationPendingException -> { state.pendingRegId = e.regId; state.paymentFailed = e.canRetry; state.autosave() }
                    is selo.Nachipa01.data.repo.OtpRequiredException -> {
                        // The verified-number pass expired or was used: confirm the number again, then come back here.
                        state.otpToken = null; state.otpFor = null; state.pendingRegId = null; app.otpSent.remove(msisdn)
                        pages.indexOfFirst { it.title == "Confirm your number" }.takeIf { it >= 0 }?.let { index = it }
                    }
                }
                error = when (e) {
                    is selo.Nachipa01.data.repo.OtpRequiredException -> "Please confirm your number again with a new SMS code."
                    else -> e.message ?: "We couldn't create your account. Check your connection and try again."
                }
                app.fail(error)
            }
            submitting = null
        }
    }

    // A freshly verified number opens the next step on its own; no extra tap on Next.
    state.afterOtp = { scope.launch { kotlinx.coroutines.delay(600); if (pages[index].title == "Confirm your number") next() } }

    val label = if (page.from == page.to) "Step ${page.from} of ${total(role)}" else "Steps ${page.from}–${page.to} of ${total(role)}"
    val titles = mapOf(Role.BUYER to "Buyer profile", Role.SELLER to "Seller profile", Role.AGENT to "Agent profile", Role.RIDER to "Rider application")
    Column(Modifier.fillMaxSize()) {
        SeloHeader(titles[role]!!, "$label · ${page.title}", onBack = ::back, steps = page.to to total(role),
            trailing = { Row(verticalAlignment = Alignment.CenterVertically) { Icon(Icons.Outlined.CloudDone, null, tint = Color.White.copy(alpha = .85f), modifier = Modifier.size(14.dp))
                Text(" Autosaved", color = Color.White.copy(alpha = .85f), fontSize = 11.sp) } })
        FormColumn {
            page.body(state)
            ErrorText(error)
            if (last) {
                // Demo: no registration fee is charged, so sellers and agents just create the account.
                val cta = when { role == Role.BUYER -> "Create my account"; role == Role.RIDER -> "Submit application"
                    app.backend is selo.Nachipa01.data.repo.DemoBackend -> "Create my account"
                    // Outside Zambia the fee is set per country, in its currency (the server charges it; the prompt shows the amount).
                    selo.Nachipa01.domain.Dialing.of(state["mobile"]).code != "ZM" -> if (state.pendingRegId != null && state.paymentFailed) "Send the payment prompt again" else if (state.pendingRegId != null) "Check payment" else "Authorise registration fee & submit"
                    state.pendingRegId != null && state.paymentFailed -> "Send the K ${app.config.collectAsState().value.sellerRegistrationFee.toInt()} prompt again"
                    state.pendingRegId != null -> "Check payment"
                    else -> "Authorise K ${app.config.collectAsState().value.sellerRegistrationFee.toInt()} & submit" }
                PrimaryButton(cta, loading = submitting != null, onClick = ::next)
                if (submitting != null) Sub("$submitting…")
            } else BackNextRow(onBack = ::back, onNext = ::next)
            Spacer(Modifier.height(24.dp))
        }
    }
}

/* =========================================================== page catalogue */

internal fun pagesFor(role: Role, bank: List<SecurityQuestion>): List<Page> {
    val security = Page("Security", 0, 0, ::validateSecurity) { SecurityPage(it, bank) }
    fun sec(n: Int) = Page(security.title, n, n, security.validate, security.body)
    val otp = Page("Confirm your number", 1, 1, { s -> if (s.otpToken == null || s.otpFor != s.msisdn()) "Confirm your number with the SMS code first." else null }) { OtpPage(it) }
    return withOtp(otp, when (role) {
        Role.BUYER -> listOf(
            Page("Personal information", 1, 1, { s -> req(s, "fullName" to "full name") ?: mobileProblem(s) ?: idProblem(s) }) { BuyerPersonal(it) },
            Page("Address & interests", 2, 3, { s -> if (s["lat"].isBlank()) "Choose your delivery address." else null }) { AddressPage(it, "What do you shop for?", buyerCats, "Landmark (helps riders)") },
            sec(4),
            Page("Review & terms", 5, 6, { s -> terms(s, "terms", "privacy") }) { BuyerReview(it) },
        )
        Role.SELLER -> listOf(
            Page("Your business", 1, 1, { s -> (if (s["businessCategory"].isBlank()) "Choose what you sell: Restaurant, Retail, Car dealer or Real estate." else null) ?: (if (corporate(s)) corporateProblem(s) else req(s, "storeName" to "shop or trading name", "fullName" to "your full name")) ?: mobileProblem(s)
                ?: if ("shopBanner" !in s.docs) "Add your shop banner — take a photo or choose one from your gallery." else null }) { BusinessPage(it, false) },
            Page("Location & categories", 2, 3, { s -> (if (s["lat"].isBlank()) "Set your store location on the map." else null) ?: if ((s.chips["categories"] ?: emptySet()).isEmpty()) "Pick at least one category." else null }) {
                AddressPage(it, when (it["businessCategory"]) { selo.Nachipa01.domain.RestaurantForm.CAR_DEALER -> "What vehicles do you sell?"
                    selo.Nachipa01.domain.RestaurantForm.REAL_ESTATE -> "What property do you sell or rent?"; else -> "What do you sell?" },
                    selo.Nachipa01.domain.RestaurantForm.categoriesFor(it["businessCategory"]),
                    if (it["businessCategory"] in BIG_TICKET) "Nearest landmark (for buyers' visits)" else "Pickup landmark for riders") },
            Page("Verification (KYC)", 4, 4, ::kycProblem) { KycPage(it) },
            Page("Payout wallet", 5, 5, ::validateWallet) { WalletPage(it, "Where should we pay you?") },
            sec(6),
            Page("Review, terms & fee", 7, 9, { s -> terms(s, "terms", "fee") }) { SellerReview(it) },
        )
        Role.AGENT -> listOf(
            Page("Agency & hub", 1, 2, { s -> (if (corporate(s)) corporateProblem(s) else req(s, "fullName" to "your full name (as on your NRC)")) ?: mobileProblem(s)
                ?: req(s, "hub" to "operating hub") }) { AgentHubPage(it) },
            Page("Verification & wallet", 3, 4, { s -> kycProblem(s) ?: validateWallet(s) }) {
                KycPage(it); WalletPage(it, "Commission wallet") },
            sec(5),
            Page("Agreement & fee", 6, 8, { s -> terms(s, "conduct", "terms") }) { AgentAgreement(it) },
        )
        Role.RIDER -> listOf(
            Page("Your service & NRC", 1, 2, { s -> (if (s["operatorType"].isBlank()) "Choose the type of service you want to provide." else null)
                ?: req(s, "firstName" to "first name", "surname" to "surname") ?: mobileProblem(s) ?: idProblem(s) }) { OperatorTypePicker(it); RiderPersonal(it) },
            // Cyclists are never asked for a driving licence: only a profile photo.
            Page("Licence & photo", 3, 4, { s -> if (isCyclist(s) || licenceIsId(s)) docs(s, "portrait") else docs(s, "licenceFront", "licenceBack", "portrait")
                ?: req(s, "licenceClass" to "licence class") ?: dateProblem(s, "licenceExpiry", "licence expiry date", required = true) }) { RiderLicence(it) },
            Page("Your vehicle", 5, 5, { s -> noService(s) ?: if (isCyclist(s)) null else req(s, "make" to "make", "model" to "model", "plate" to "number plate") ?: cargoVehicleProblem(s) ?: docs(s, "vehicle", "blueBook")
                ?: (if (wantsPassengers(s)) docs(s, "insurance") else null) ?: dateProblem(s, "insuranceExpiry", "insurance expiry date", required = wantsPassengers(s))
                ?: dateProblem(s, "roadworthyExpiry", "roadworthiness expiry date", required = false) }) { RiderVehicle(it) },
            Page("Area & hours", 6, 7, { s -> req(s, "area" to "home area") ?: if (s.hours.none { it.value }) "Choose at least one working day." else null }) { RiderArea(it) },
            Page("Payout wallet", 8, 8, ::validateWallet) { WalletPage(it, "Where should we pay you?") },
            sec(9),
            Page("Terms & referral", 10, 11, { s -> terms(s, "terms", "fund", "withdrawFee") }) { RiderTerms(it) },
        )
    })
}

/** The SMS confirmation sits right after the page where the number is entered (always the first page). */
private fun withOtp(otp: Page, pages: List<Page>) = listOf(pages.first(), Page(otp.title, pages.first().to, pages.first().to, otp.validate, otp.body)) + pages.drop(1)

/** Beem OTP: auto-detects the SMS PIN or takes it typed; proves the number before the account exists. */
@Composable
private fun OtpPage(s: RegState) {
    val app = LocalAppState.current
    val m = s.msisdn() ?: run { ErrorText("Go back and enter a valid mobile number."); return }
    OtpVerification(m, verified = s.otpToken != null && s.otpFor == m) { token -> s.otpToken = token; s.otpFor = m; s.otpAt = System.currentTimeMillis(); app.backend.setPreAuth(m, token)
        s.autosave(); app.ok("Number verified"); s.afterOtp() }
}

/* ============================================================ validation */

private fun req(s: RegState, vararg f: Pair<String, String>): String? = f.firstOrNull { s[it.first].isBlank() }?.let { "Enter your ${it.second}." }
private fun mobileProblem(s: RegState) = if (s.msisdn() == null) (if (selo.Nachipa01.domain.Dialing.of(s["mobile"]).code == "ZM") "Enter a valid Airtel, MTN or Zamtel number." else "Enter a valid ${selo.Nachipa01.domain.Dialing.of(s["mobile"]).name} mobile number.")
    // only countries activated in the back office (the picker's list) can sign up
    else selo.Nachipa01.domain.Dialing.signupProblem(s.msisdn(), selo.Nachipa01.ui.components.MsisdnInput.countries.value)
/** The rider chose their driver's licence as ID on the first page: those photos are the licence photos too (asked once). */
internal fun licenceIsId(s: RegState) = s["idType"] == "Driver's licence"

/** Licence photos sent with the application: the ID photos when the licence is the ID. */
internal fun <T> licenceFromId(s: RegState, docs: Map<String, T>): Map<String, T> =
    if (!licenceIsId(s)) docs else docs + listOfNotNull(docs["idFront"]?.let { "licenceFront" to it }, docs["idBack"]?.let { "licenceBack" to it })

private fun docs(s: RegState, vararg keys: String) = keys.firstOrNull { it !in s.docs }?.let { "Add a photo of your ${docLabel(it)}." }
private fun terms(s: RegState, vararg keys: String) = if (keys.any { s.ticks[it] != true }) "Tick each agreement to continue." else null
private fun walletMode(s: RegState) = s["walletMode"].ifBlank { Payout.REGISTERED }
private fun validateWallet(s: RegState): String? =
    Payout.problem(walletMode(s), s.msisdn(), s["walletOther"], s["walletOtherConfirm"], s.walletNetwork, s["walletLookup"], s.ticks["walletConfirmed"] == true)
private fun validateSecurity(s: RegState): String? {
    if (s.questionIds.toSet().size != SecurityQuestions.REQUIRED) return "Choose ${SecurityQuestions.REQUIRED} of the ${SecurityQuestions.OFFERED} questions."
    s.questionIds.forEach { id -> Validation.answerProblem(s.answers[id].orEmpty())?.let { return "Answer \"${SecurityQuestions.textFor(id)}\": $it" } }
    Validation.pinProblem(s.pin)?.let { return it }
    if (s.pin != s.pinConfirm) return "PINs don't match. Try again."
    return null
}
/** Corporate sellers and agencies register the organisation, not a person. */
private fun corporate(s: RegState) = s.role.let { it == Role.SELLER || it == Role.AGENT } && s["businessType"].contains("orporate")
private fun corporateProblem(s: RegState) = Validation.corporateProblem(s["storeName"], s["regNumber"], s["tpin"], s["regAddress"])
private val PERSONAL_KEYS = setOf("fullName", "idType", "idNumber", "nrc")
private val CORPORATE_KEYS = setOf("regNumber", "tpin", "regAddress")
private val PERSONAL_DOCS = setOf("idFront", "idBack", "portrait")
private val CORPORATE_DOCS = setOf("businessReg", "tpinCert")
/** Only the fields for the chosen account type are sent (switching type never leaks the other form's details). */
internal fun submittedText(s: RegState): Map<String, String> = s.text.toMap().filterKeys { k ->
    if (corporate(s)) k !in PERSONAL_KEYS else s.role != Role.SELLER && s.role != Role.AGENT || k !in CORPORATE_KEYS }
    // Expiry dates typed day-first (26/03/2029) reach the server as YYYY-MM-DD.
    .mapValues { (k, v) -> if (k in DATE_KEYS) selo.Nachipa01.domain.ExpiryDates.iso(v) else v }
/** Individual agents sign up with their NRC only. */
private fun nrcOnly(s: RegState) = s.role == Role.AGENT && !corporate(s)
/** KYC: individuals give their ID and a selfie; corporates give the certificate of incorporation. */
private fun kycProblem(s: RegState): String? =
    if (corporate(s)) docs(s, "businessReg")
    else (if (nrcOnly(s) && s["idType"].ifBlank { "NRC" } != "NRC") "Agents sign up with their NRC." else null) ?: idProblem(s) ?: docs(s, "portrait")

/** ID type, number (format checked) and the photos that type needs. */
private fun idProblem(s: RegState): String? = Validation.idProblem(s["idType"], s["idNumber"])
    ?: Validation.idPhotos(s["idType"]).firstOrNull { it.first !in s.docs }?.let { "Add a photo of your ${it.second.lowercase()} — take one or choose it from your gallery." }

private fun isCyclist(s: RegState) = s["operatorType"] == "CYCLIST"
private fun wantsPassengers(s: RegState) = (riderServicesOf(s)["services"] as? Map<*, *>)?.get("passenger") == true
/** Every rider offers at least one service their vehicle can do. */
private fun noService(s: RegState) = if ((riderServicesOf(s)["services"] as? Map<*, *>)?.values?.none { it == true } != false) "Choose at least one service you want to offer." else null
/** Dates as YYYY-MM-DD (the server checks them too); an expired document can't be submitted. */
private fun dateProblem(s: RegState, key: String, label: String, required: Boolean): String? = selo.Nachipa01.domain.ExpiryDates.problem(s[key], label, required)
private val DATE_KEYS = setOf("licenceExpiry", "insuranceExpiry", "roadworthyExpiry")
private fun docLabel(k: String) = mapOf("businessReg" to "certificate of incorporation", "nrcFront" to "NRC (front)", "nrcBack" to "NRC (back)", "portrait" to "face (portrait)",
    "licenceFront" to "driver's licence (front)", "licenceBack" to "driver's licence (back)", "vehicle" to "vehicle", "blueBook" to "vehicle registration (blue book)",
    "insurance" to "insurance certificate", "roadworthy" to "roadworthiness certificate")[k] ?: k

private val buyerCats = listOf("Fresh produce", "Fast food", "Electronics", "Fashion", "Home", "Beauty", "Hardware", "Baby", "Groceries")
private val BIG_TICKET = setOf(selo.Nachipa01.domain.RestaurantForm.CAR_DEALER, selo.Nachipa01.domain.RestaurantForm.REAL_ESTATE)

/* ================================================================= pages */

@Composable private fun F(s: RegState, key: String, label: String, kb: KeyboardType = KeyboardType.Text, m: Modifier = Modifier, ph: String? = null) =
    SeloField(label, s[key], { s.set(key, it) }, m, keyboard = kb, placeholder = ph)

/**
 * An expiry date: typed as on the document (26/03/2029) or picked from a calendar. A date that can't be used says why
 * right under the field, so nobody is stopped at the end of the form.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable private fun DateField(s: RegState, key: String, label: String, m: Modifier = Modifier) {
    var open by remember { mutableStateOf(false) }
    Column(m) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            SeloField(label, s[key], { s.set(key, it) }, Modifier.weight(1f), placeholder = "DD/MM/YYYY")
            IconButton(onClick = { open = true }) { Icon(Icons.Outlined.CalendarMonth, "Pick the date", tint = Selo.Red) }
        }
        val v = s[key]
        val what = mapOf("licenceExpiry" to "licence expiry date", "insuranceExpiry" to "insurance expiry date", "roadworthyExpiry" to "roadworthiness expiry date")[key] ?: "date"
        val hint = if (v.isBlank()) null else selo.Nachipa01.domain.ExpiryDates.problem(v, what, required = false)
        if (hint != null && (v.length >= 8)) Text(hint, color = Selo.Red, fontSize = 11.sp)
    }
    if (open) {
        val start = selo.Nachipa01.domain.ExpiryDates.parse(s[key]) ?: java.time.LocalDate.now().plusYears(1)
        val st = rememberDatePickerState(initialSelectedDateMillis = start.atStartOfDay(java.time.ZoneOffset.UTC).toInstant().toEpochMilli())
        DatePickerDialog(onDismissRequest = { open = false }, confirmButton = {
            TextButton(onClick = {
                st.selectedDateMillis?.let { ms -> s.set(key, selo.Nachipa01.domain.ExpiryDates.display(java.time.Instant.ofEpochMilli(ms).atZone(java.time.ZoneOffset.UTC).toLocalDate())) }
                open = false
            }) { Text("OK") }
        }, dismissButton = { TextButton(onClick = { open = false }) { Text("Cancel") } }) { DatePicker(st) }
    }
}

@Composable private fun MobileField(s: RegState) =
    F(s, "mobile", "Mobile number * (your login)", KeyboardType.Phone, ph = "097 123 4567")

@Composable
private fun BuyerPersonal(s: RegState) {
    val pick = rememberPhotoSource("Profile photo") { s.docs["profilePhoto"] = it; s.autosave() }
    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.clickable { pick() }) {
        Box(Modifier.size(60.dp).background(if ("profilePhoto" in s.docs) Selo.Green else Selo.RedTint, CircleShape), contentAlignment = Alignment.Center) {
            Icon(Icons.Outlined.PhotoCamera, null, tint = if ("profilePhoto" in s.docs) Color.White else Selo.Red)
        }
        Spacer(Modifier.width(12.dp)); Column { H("Profile photo", 14); Sub("Optional · camera or gallery") }
    }
    F(s, "fullName", "Full name *")
    MobileField(s)
    F(s, "email", "Email (optional)", KeyboardType.Email)
    IdentitySection(s)
    Text("Gender", fontSize = 12.sp, color = Selo.Mute, fontWeight = FontWeight.Bold)
    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        listOf("Female", "Male", "Prefer not to say").forEach { g -> SeloChip(g, s["gender"] == g) { s.set("gender", g) } }
    }
    NoteBox("Next we send an SMS code to confirm this number is yours.")
}

@Composable
private fun AddressPage(s: RegState, catTitle: String, cats: List<String>, landmarkLabel: String) {
    val place = s["lat"].toDoubleOrNull()?.let { lat ->
        selo.Nachipa01.data.model.Place(s["placeRef"].ifBlank { "pin" }, s["addressLabel"], s["address"], lat, s["lng"].toDoubleOrNull() ?: 0.0,
            selo.Nachipa01.domain.Cities.cityOf(lat, s["lng"].toDoubleOrNull() ?: 0.0)?.id, s["district"], s["area"], true, false, null, s["placeId"].ifBlank { null })
    }
    // Search (Places API New, Zambia only), "Use my location" or "Pick on map"; geocoded once and saved with the account.
    selo.Nachipa01.ui.components.AddressCard(if (s.role == Role.SELLER && s["businessCategory"] == selo.Nachipa01.domain.RestaurantForm.CAR_DEALER) "Showroom, yard or office location *"
        else if (s.role == Role.SELLER && s["businessCategory"] == selo.Nachipa01.domain.RestaurantForm.REAL_ESTATE) "Office or business location *"
        else if (s.role == Role.SELLER) "Store location *" else if (s.role == Role.AGENT) "Your location *" else "Delivery address *",
        place, { p -> run {
            s.set("lat", p.lat.toString()); s.set("lng", p.lng.toString()); s.set("address", p.address); s.set("addressLabel", p.label)
            s.set("placeId", p.placeId ?: ""); s.set("placeRef", p.id); s.set("area", p.neighbourhood ?: p.label); s.set("district", p.cityName ?: s["district"])
            selo.Nachipa01.domain.Cities.byId(p.cityId)?.let { s.set("province", it.province) }
        } }, icon = if (s.role == Role.SELLER) Icons.Outlined.Storefront else Icons.Outlined.Home)
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        F(s, "province", "Province", m = Modifier.weight(1f)); F(s, "district", "District", m = Modifier.weight(1f))
    }
    F(s, "landmark", landmarkLabel)
    if (catTitle.isNotBlank()) { H(catTitle, 14); ChipGroup(cats, s.chips["categories"] ?: emptySet()) { s.toggle("categories", it) } }
}

@Composable
private fun SecurityPage(s: RegState, bank: List<SecurityQuestion>) {
    H("Choose 3 security questions", 14)
    Sub("Tap 3 of these 4 questions and answer them. We'll ask the same 3 if you ever forget your PIN.")
    s.offered.forEach { q ->
        val picked = q.id in s.questionIds
        val order = s.questionIds.indexOf(q.id) + 1
        val full = !picked && s.questionIds.size >= SecurityQuestions.REQUIRED
        Column(Modifier.fillMaxWidth().background(if (picked) Selo.RedTint else Color.White, RoundedCornerShape(12.dp))
            .border(1.5.dp, if (picked) Selo.Red else Selo.Field, RoundedCornerShape(12.dp))) {
            Row(Modifier.fillMaxWidth().clickable(enabled = !full) {
                if (picked) { s.questionIds.remove(q.id); s.answers.remove(q.id) } else s.questionIds.add(q.id)
            }.padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(24.dp).background(if (picked) Selo.Red else Color.White, CircleShape)
                    .border(1.5.dp, if (picked) Selo.Red else Selo.Field, CircleShape), contentAlignment = Alignment.Center) {
                    if (picked) Text("$order", color = Color.White, fontSize = 12.sp, fontWeight = FontWeight.ExtraBold)
                }
                Spacer(Modifier.width(10.dp))
                Text(q.text, fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold, color = if (full) Selo.Mute else Selo.Ink, modifier = Modifier.weight(1f))
            }
            if (picked) SeloField("Your answer", s.answers[q.id].orEmpty(), { s.answers[q.id] = it }, Modifier.padding(start = 12.dp, end = 12.dp, bottom = 12.dp), secret = true)
        }
    }
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text("${s.questionIds.size} of ${SecurityQuestions.REQUIRED} chosen", color = Selo.Mute, fontSize = 12.sp, modifier = Modifier.weight(1f))
        TextButton({
            val previous = s.offered.map { it.id }.toSet()
            s.offered.clear(); s.questionIds.clear(); s.answers.clear()
            s.offered.addAll(SecurityQuestions.offer(bank, exclude = previous))
        }) { Text("Show 4 other questions", color = Selo.Red, fontWeight = FontWeight.Bold) }
    }
    Sub("These questions help us verify it's really you if you ever forget your PIN. Answers are not case sensitive.")
    H("Create a 5-digit PIN", 14); PinInput(s.pin, { s.pin = it })
    H("Confirm PIN", 14); PinInput(s.pinConfirm, { s.pinConfirm = it }, error = s.pinConfirm.length == 5 && s.pin != s.pinConfirm)
    if (s.role != Role.RIDER) SwitchRow("Unlock with fingerprint", s.biometric, { s.biometric = it })
}

@Composable
private fun ReviewCard(rows: List<Pair<String, String>>) = SeloCard { rows.forEach { KvRow(it.first, it.second) } }

@Composable
private fun Tick(s: RegState, key: String, text: String) = CheckRow(s.ticks[key] == true, { s.ticks[key] = it }, text)

@Composable
private fun BuyerReview(s: RegState) {
    ReferralField(s)
    ReviewCard(listOf("Name" to s["fullName"], "Mobile (login)" to (s.msisdn()?.let(Validation::maskMsisdn) ?: ""),
        "Address" to s["area"], "Interests" to (s.chips["categories"]?.joinToString() ?: "—"), "Security" to "3 questions · PIN set"))
    selo.Nachipa01.ui.screens.account.LegalLinks(listOf(selo.Nachipa01.ui.screens.account.LegalDoc.TERMS, selo.Nachipa01.ui.screens.account.LegalDoc.PRIVACY))
    Tick(s, "terms", "I have read and accept the Terms of Use")
    Tick(s, "privacy", "I accept the Privacy Policy")
    Tick(s, "updates", "I agree to receive order updates in the app")
    NoteBox("Payments are protected by Selo Escrow: sellers are paid only after a rider collects your order. For large orders, cars and property, only after you give your code.")
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun BusinessPage(s: RegState, agent: Boolean) {
    if (!agent) {
        // Business classification: restaurants get the restaurant onboarding (headquarters, branches) after sign-up.
        Text("What do you sell? *", fontSize = 12.sp, color = Selo.Mute, fontWeight = FontWeight.Bold)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            selo.Nachipa01.domain.RestaurantForm.BUSINESS_CATEGORIES.forEach { t -> SeloChip(t, s["businessCategory"] == t) {
                if (s["businessCategory"] != t) s.chips["categories"] = emptySet()   // categories differ per business
                s.set("businessCategory", t) } }
        }
        when (s["businessCategory"]) {
            selo.Nachipa01.domain.RestaurantForm.RESTAURANT ->
                Sub("After your account is created we'll ask a few restaurant details: brand, branches, hours and your headquarters address.")
            selo.Nachipa01.domain.RestaurantForm.CAR_DEALER -> {
                Text("How do you sell cars?", fontSize = 12.sp, color = Selo.Mute, fontWeight = FontWeight.Bold)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    listOf("DEALERSHIP" to "Dealership or car yard", "PRIVATE" to "Private seller (my own car)").forEach { (k, l) ->
                        SeloChip(l, s["carKind"].ifBlank { "DEALERSHIP" } == k) { s.set("carKind", k) } }
                }
                NoteBox("After your account is created you'll set up your dealer profile (business details and documents for verification) and add your first car. " +
                    "Buyers pay into Selo Escrow and the money is released after they accept the car.", Tone.INFO)
            }
            selo.Nachipa01.domain.RestaurantForm.REAL_ESTATE ->
                NoteBox("After your account is created you'll set up your Real Estate profile: owner, agent, agency, developer or landlord, with documents for verification. " +
                    "Each property's papers are reviewed separately when you list it. Land, houses, flats, offices and rentals are all welcome.", Tone.INFO)
        }
    }
    Text("Business type", fontSize = 12.sp, color = Selo.Mute, fontWeight = FontWeight.Bold)
    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        listOf("Individual", "Corporate").forEach { t -> SeloChip(t, (s["businessType"].ifBlank { "Individual" }) == t) { s.set("businessType", t) } }
    }
    LaunchedEffect(Unit) { if (s["businessType"].isBlank()) s.set("businessType", "Individual") }
    val pick = rememberPhotoSource("Business logo") { s.docs["logo"] = it; s.autosave() }
    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.clickable { pick() }) {
        Box(Modifier.size(58.dp).background(if ("logo" in s.docs) Selo.Green else Selo.RedTint, RoundedCornerShape(14.dp)), contentAlignment = Alignment.Center) {
            Icon(Icons.Outlined.Storefront, null, tint = if ("logo" in s.docs) Color.White else Selo.Red)
        }
        Spacer(Modifier.width(12.dp)); Column { H("Business logo", 14); Sub("Square image · shown on your store") }
    }
    if (!agent) {
        // Sellers upload their own shop banner: it heads the shop page buyers see.
        val pickBanner = rememberPhotoSource("Shop banner") { s.docs["shopBanner"] = it; s.autosave() }
        Box(Modifier.fillMaxWidth().height(110.dp).clip(RoundedCornerShape(14.dp)).background(if ("shopBanner" in s.docs) Selo.GreenTint else Selo.RedTint)
            .border(1.5.dp, if ("shopBanner" in s.docs) Selo.Green else Selo.Red.copy(.4f), RoundedCornerShape(14.dp)).clickable { pickBanner() }, contentAlignment = Alignment.Center) {
            s.docs["shopBanner"]?.let { coil3.compose.AsyncImage(it, "Shop banner", Modifier.fillMaxSize(), contentScale = androidx.compose.ui.layout.ContentScale.Crop) }
            if ("shopBanner" !in s.docs) Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Icon(Icons.Outlined.AddPhotoAlternate, null, tint = Selo.Red); Text("Shop banner *", fontWeight = FontWeight.Bold, color = Selo.Red)
                Text(when (s["businessCategory"]) { selo.Nachipa01.domain.RestaurantForm.CAR_DEALER -> "Wide photo of your showroom, yard or cars"
                    selo.Nachipa01.domain.RestaurantForm.REAL_ESTATE -> "Wide photo of your office or one of your properties"; else -> "Wide photo of your shop or products" } + " · camera or gallery",
                    fontSize = 11.sp, color = Selo.Mute) }
        }
    }
    if (corporate(s)) {
        CorporateFields(s)
        F(s, "description", "Describe what you sell")
        F(s, "mobile", "Business mobile * (login)", KeyboardType.Phone, ph = "097 123 4567")
    } else {
        F(s, "storeName", "Shop or trading name *")
        F(s, "fullName", "Your full name (as on your ID) *")
        F(s, "description", "Describe what you sell")
        MobileField(s)
    }
    NoteBox("This number can't already be registered as a Buyer, Agent or Rider.")
}

/**
 * Identity on every sign-up form: NRC, passport or driver's licence. NRC numbers are formatted as XXXXXX/XX/X while
 * typing; photos come from the live camera or the gallery.
 */
@Composable
private fun IdentitySection(s: RegState, nrcOnly: Boolean = false) {
    H(if (nrcOnly) "Your NRC *" else "Your ID *", 14)
    val type = if (nrcOnly) "NRC" else s["idType"].ifBlank { "NRC" }
    LaunchedEffect(nrcOnly) { if (s["idType"].isBlank() || nrcOnly && s["idType"] != "NRC") { s.set("idType", "NRC"); s.set("idNumber", Validation.formatIdNumber("NRC", s["idNumber"])) } }
    if (!nrcOnly) Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        Validation.ID_TYPES.forEach { t -> SeloChip(t, type == t) {
            if (t != type) { s.set("idType", t); s.set("idNumber", Validation.formatIdNumber(t, s["idNumber"])); s.docs.remove("idFront"); s.docs.remove("idBack"); s.autosave() } } }
    }
    val number = s["idNumber"]
    val complete = when (type) { "NRC" -> number.length == 11; else -> number.length >= 5 }
    SeloField(when (type) { "NRC" -> "NRC number *"; "Passport" -> "Passport number *"; else -> "Driver's licence number *" }, number,
        { s.set("idNumber", Validation.formatIdNumber(type, it)); if (type == "NRC") s.set("nrc", Validation.formatIdNumber(type, it)) },
        keyboard = if (type == "NRC") KeyboardType.Number else KeyboardType.Ascii, placeholder = when (type) { "NRC" -> "XXXXXX/XX/X"; "Passport" -> "e.g. ZN123456"; else -> "As printed on the licence" },
        error = if (complete) Validation.idProblem(type, number) else null)
    if (type == "NRC") Sub("Type the 9 digits — the slashes are added for you.")
    DocGrid(s, Validation.idPhotos(type))
}

@Composable
private fun DocGrid(s: RegState, items: List<Pair<String, String>>) {
    items.chunked(2).forEach { row ->
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            row.forEach { (key, label) ->
                // The portrait is a live selfie: front camera only, never the gallery.
                val pick = if (key == "portrait") rememberSelfieCapture { s.docs[key] = it; s.autosave() }
                    else rememberPhotoSource(label) { s.docs[key] = it; s.autosave() }
                DocTile(label, key in s.docs, Modifier.weight(1f)) { pick() }
            }
            if (row.size == 1) Spacer(Modifier.weight(1f))
        }
    }
}

/** Organisation details for corporate sellers and agencies — no personal details. */
@Composable
private fun CorporateFields(s: RegState) {
    F(s, "storeName", "Registered organisation name *", ph = "As on the PACRA certificate")
    SeloField("Company registration number *", s["regNumber"], { s.set("regNumber", it.uppercase().filter { c -> c.isLetterOrDigit() || c == '/' || c == '-' }.take(20)) },
        keyboard = KeyboardType.Ascii, placeholder = "e.g. 120190012345")
    // TPIN: digits only, exactly 10 (letters, spaces and symbols are dropped as you type).
    SeloField("TPIN * (${s["tpin"].length}/10 digits)", s["tpin"], { s.set("tpin", Validation.formatTpin(it)) }, keyboard = KeyboardType.Number,
        placeholder = "e.g. 1002345678", error = if (s["tpin"].isNotEmpty() && s["tpin"].length < 10) "TPIN must be exactly 10 digits." else null)
    F(s, "regAddress", "Registered address *", ph = "Plot, street, area, town")
}

@Composable
private fun KycPage(s: RegState) {
    Sub("Take clear photos in good light, or choose saved photos from your gallery. Only our compliance team can see these.")
    if (corporate(s)) {
        H("Company documents *", 14)
        ReviewCard(listOf("Organisation" to s["storeName"], "Registration no." to s["regNumber"], "TPIN" to s["tpin"]))
        DocGrid(s, listOf("businessReg" to "Certificate of incorporation *", "tpinCert" to "TPIN certificate (optional)"))
    } else {
        IdentitySection(s, nrcOnly = nrcOnly(s))
        DocGrid(s, listOf("portrait" to "Portrait selfie *"))
    }
}

/**
 * Payout wallet: the registered (verified) number on its own network is selected by default; the person can
 * switch to another number and provider. Either way Lipila looks up the name on the wallet and the person
 * confirms this is where they want to be paid.
 */
@Composable
private fun WalletPage(s: RegState, title: String) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    var looking by remember { mutableStateOf(false) }
    var err by remember { mutableStateOf<String?>(null) }
    val registered = s.msisdn()
    val mode = walletMode(s)
    fun reset() { s.walletHolder = null; s.set("walletLookup", ""); s.ticks["walletConfirmed"] = false }
    // Keep "wallet" (sent to the server) in step with the chosen option.
    LaunchedEffect(mode, registered, s["walletOther"]) {
        val n = Payout.walletNumber(mode, registered, s["walletOther"]) ?: ""
        if (s["wallet"] != n) { s.set("wallet", n); s.set("walletConfirm", n) }
        if (mode == Payout.REGISTERED) registered?.let { Payout.networkFor(it) }?.let { if (s.walletNetwork != it) s.walletNetwork = it }
        else Payout.networkFor(s["walletOther"])?.let { if (s.walletNetwork != it) { s.walletNetwork = it; reset() } }
    }
    H(title, 14)
    Sub("We pay your earnings to this mobile money number.")
    @Composable fun Option(key: String, head: String, sub: String) {
        val on = mode == key
        Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(if (on) Selo.RedTint else Color.White).border(1.4.dp, if (on) Selo.Red else Selo.Line, RoundedCornerShape(12.dp))
            .clickable { if (!on) { s.set("walletMode", key); reset() } }.padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) { Text(head, fontWeight = FontWeight.Bold); Text(sub, color = Selo.Mute, fontSize = 12.sp) }
            RadioButton(on, { s.set("walletMode", key); reset() }, colors = RadioButtonDefaults.colors(selectedColor = Selo.Red))
        }
    }
    val regNet = registered?.let { Payout.networkFor(it) }
    Option(Payout.REGISTERED, "My registered number", registered?.let { "${Payout.display(it)} · ${regNet ?: "not a mobile money network"}" } ?: "Enter your mobile number first")
    Option(Payout.OTHER, "Another number", "A different number or provider")
    if (mode == Payout.OTHER) {
        Payout.NETWORKS.forEach { (n, op) ->
            val on = s.walletNetwork == n
            Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(if (on) Selo.RedTint else Color.White).border(1.4.dp, if (on) Selo.Red else Selo.Line, RoundedCornerShape(12.dp))
                .clickable { s.walletNetwork = n; reset() }.padding(10.dp), verticalAlignment = Alignment.CenterVertically) {
                selo.Nachipa01.ui.payments.OperatorMark(op, 34.dp)
                Text("  $n", fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
                RadioButton(on, { s.walletNetwork = n; reset() }, colors = RadioButtonDefaults.colors(selectedColor = Selo.Red))
            }
        }
        SeloField("Payout number", s["walletOther"], { s.set("walletOther", it.take(16)); reset() }, keyboard = KeyboardType.Phone, placeholder = "e.g. 0971 234 567")
        SeloField("Confirm payout number", s["walletOtherConfirm"], { s.set("walletOtherConfirm", it.take(16)); reset() }, keyboard = KeyboardType.Phone)
    } else regNet?.let { n ->
        Payout.NETWORKS.firstOrNull { it.first == n }?.let { (_, op) ->
            Row(verticalAlignment = Alignment.CenterVertically) { selo.Nachipa01.ui.payments.OperatorMark(op, 28.dp); Text("  Paid via $n", fontWeight = FontWeight.Bold) }
        }
    }
    // Look the name up automatically once the number is complete; retried, and never a dead end.
    val number = Payout.walletNumber(mode, registered, s["walletOther"])
    val ready = number != null && Payout.problem(mode, registered, s["walletOther"], s["walletOtherConfirm"], s.walletNetwork, "x", true) == null
    suspend fun lookUp() {
        val m = number ?: return
        looking = true; err = null
        var res: Payout.Lookup? = null
        for (i in 1..Payout.APP_TRIES) {
            res = runCatching { app.backend.lookupWallet(m) }.getOrElse { e -> Payout.Lookup(null, "failed", e.message) }
            if (res.status != "failed") break
            kotlinx.coroutines.delay(1_500)
        }
        val r = res!!
        s.walletHolder = r.name; s.set("walletLookup", r.status); err = if (r.found) null else r.message
        looking = false; s.autosave()
    }
    LaunchedEffect(number, ready, s.walletNetwork) { if (ready && s["walletLookup"].isBlank() && !looking) lookUp() }
    val status = s["walletLookup"]
    val holder = s.walletHolder
    when {
        !ready -> {}
        looking || status.isBlank() -> Row(verticalAlignment = Alignment.CenterVertically) {
            CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = Selo.Red)
            Text("  Checking the name on this wallet…", color = Selo.Mute, fontSize = 13.sp)
        }
        else -> Column(Modifier.fillMaxWidth().background(if (holder != null) Selo.GreenTint else Selo.AmberTint, RoundedCornerShape(12.dp))
            .border(1.4.dp, if (holder != null) Color(0xFFA7F0D2) else Selo.Amber, RoundedCornerShape(12.dp)).padding(12.dp)) {
            if (holder != null) {
                Text("This wallet is registered to:", color = Selo.GreenDark, fontSize = 12.sp)
                Text(holder, fontWeight = FontWeight.ExtraBold, fontSize = 16.sp)
            } else {
                Text("We couldn't confirm the name", fontWeight = FontWeight.Bold)
                Text(err ?: "The name check isn't available right now. You can try again, or confirm the number and carry on.", fontSize = 12.sp)
                TextButton({ scope.launch { lookUp() } }) { Text("Try again", color = Selo.Red, fontWeight = FontWeight.Bold) }
            }
            Text("${s.walletNetwork} · ${Payout.display(number)}", fontSize = 13.sp, fontWeight = FontWeight.Bold)
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.clickable { s.ticks["walletConfirmed"] = s.ticks["walletConfirmed"] != true; s.autosave() }) {
                Checkbox(s.ticks["walletConfirmed"] == true, { s.ticks["walletConfirmed"] = it; s.autosave() }, colors = CheckboxDefaults.colors(checkedColor = Selo.Red))
                Text(if (holder != null) "Yes, this is me — pay me on this number" else "Yes, pay me on this number", fontWeight = FontWeight.Bold)
            }
            if (holder != null) TextButton({ s.set("walletMode", Payout.OTHER); reset() }) { Text("No, use a different number", color = Selo.Red) }
        }
    }
}

@Composable
private fun SellerReview(s: RegState) {
    ReferralField(s)
    val cfg by LocalAppState.current.config.collectAsState()
    ReviewCard(listOf("Store" to s["storeName"], "Sells" to s["businessCategory"].substringBefore(" /").ifBlank { "—" }, "Type" to (if (corporate(s)) "Corporate · reg. ${s["regNumber"]} · TPIN ${s["tpin"]}" else "Individual"), "Location" to s["area"],
        "Documents" to (if (corporate(s)) "Certificate of incorporation" else "${s["idType"].ifBlank { "NRC" }}, portrait"),
        "Payout" to "${s.walletNetwork} · ${Payout.display(s["wallet"])} · ${s.walletHolder ?: ""}", "Security" to "3 questions · PIN set"))
    selo.Nachipa01.ui.screens.account.LegalLinks(listOf(selo.Nachipa01.ui.screens.account.LegalDoc.TERMS, selo.Nachipa01.ui.screens.account.LegalDoc.SELLER, selo.Nachipa01.ui.screens.account.LegalDoc.PRIVACY))
    Tick(s, "terms", "I accept the Terms of Use, Seller Terms and Privacy Policy")
    Tick(s, "fee", "I understand a K ${cfg.flatPlatformFeeKwacha.toInt()} platform fee is deducted from each order when the rider collects")
    if (LocalAppState.current.backend is selo.Nachipa01.data.repo.DemoBackend) NoteBox("Demo: no registration fee — your shop is active as soon as you finish.", Tone.OK)
    else SeloCard {
        Text("One-time registration fee", fontWeight = FontWeight.ExtraBold)
        val home = selo.Nachipa01.domain.Dialing.of(s["mobile"]).code == "ZM"
        KvRow("Amount", if (home) Fees.formatK(Fees.kwachaToNgwee(cfg.sellerRegistrationFee)) else "Set for ${selo.Nachipa01.domain.Dialing.of(s["mobile"]).name}, in local currency")
        KvRow("Charged to", s.walletNetwork)
        Sub(if (home) "You'll get a Lipila prompt on your phone to approve." else "You'll get a mobile money prompt on your phone showing the amount to approve.")
    }
}

@Composable
private fun AgentHubPage(s: RegState) {
    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        listOf("Individual agent", "Agency (corporate)").forEach { t -> SeloChip(t, (s["businessType"].ifBlank { "Individual agent" }) == t) { s.set("businessType", t) } }
    }
    LaunchedEffect(Unit) { if (s["businessType"].isBlank()) s.set("businessType", "Individual agent") }
    if (corporate(s)) {
        CorporateFields(s)
        F(s, "mobile", "Agency mobile * (login)", KeyboardType.Phone, ph = "097 123 4567")
    } else {
        F(s, "fullName", "Your full name (as on your NRC) *")
        MobileField(s)
        Sub("You'll add your NRC number and photos on the next step.")
    }
    H("Your operating hub", 14)
    listOf("Soweto Market" to "Lusaka", "Comesa Market" to "Lusaka CBD", "Kamwala Shopping Centre" to "Lusaka", "City Market" to "Lusaka").forEach { (h, c) ->
        RadioCard(s["hub"] == h, h, c, icon = Icons.Outlined.Storefront) { s.set("hub", h); s.set("area", h) }
    }
    Text("Area you cover", fontSize = 12.sp, color = Selo.Mute, fontWeight = FontWeight.Bold)
    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) { listOf("2 km", "5 km", "10 km").forEach { r -> SeloChip(r, s["coverage"].ifBlank { "5 km" } == r) { s.set("coverage", r) } } }
}

@Composable
private fun AgentAgreement(s: RegState) {
    ReferralField(s)
    val cfg by LocalAppState.current.config.collectAsState()
    val (gross, net) = Fees.agentCommission(20_000, 10.0, cfg)
    H("How you earn", 14)
    SeloCard {
        KvRow("Sale you make for a seller", Fees.formatK(20_000))
        KvRow("Seller's rate for you (set by seller)", "10% · ${Fees.formatK(gross)}")
        KvRow("SeloNaChipa share (${cfg.agentPlatformCutPct.toInt()}% of commission)", "− ${Fees.formatK(gross - net)}", valueColor = Selo.Red)
        KvRow("You receive, daily at 00:00", Fees.formatK(net), strong = true, valueColor = Selo.Green)
    }
    Tick(s, "conduct", "I agree to the Agent Code of Conduct: sellers always enter their own PIN and security answers")
    selo.Nachipa01.ui.screens.account.LegalLinks(listOf(selo.Nachipa01.ui.screens.account.LegalDoc.TERMS, selo.Nachipa01.ui.screens.account.LegalDoc.RIDER_AGENT, selo.Nachipa01.ui.screens.account.LegalDoc.PRIVACY))
    Tick(s, "terms", "I accept the Terms of Use, Rider and Agent Terms and Privacy Policy")
    if (LocalAppState.current.backend is selo.Nachipa01.data.repo.DemoBackend) NoteBox("Demo: no registration fee — your agent tools are active as soon as you finish.", Tone.OK)
    else SeloCard { KvRow("One-time registration fee · ${s.walletNetwork}", Fees.formatK(Fees.kwachaToNgwee(cfg.sellerRegistrationFee))) }
}

@Composable
private fun RiderPersonal(s: RegState) {
    F(s, "firstName", "First name *")
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) { F(s, "otherName", "Other name", m = Modifier.weight(1f)); F(s, "surname", "Surname *", m = Modifier.weight(1f)) }
    MobileField(s)
    IdentitySection(s)
    NoteBox("Your name and ID are locked once verified. Contact support to change them later.")
    LaunchedEffect(s["firstName"], s["surname"]) { s.set("fullName", listOf(s["firstName"], s["otherName"], s["surname"]).filter { it.isNotBlank() }.joinToString(" ")) }
}

/** Operator types (functions/src/mobility/model.ts): what each can drive and which services it may ask for. */
internal val OPERATOR_TYPES = listOf("CYCLIST" to "Bicycle", "MOTORCYCLE" to "Motorbike", "CAR" to "Car", "VAN" to "Van", "TRUCK" to "Truck")
internal val OPERATOR_VEHICLES = mapOf("CYCLIST" to listOf("Bicycle", "On foot"), "MOTORCYCLE" to listOf("Motorbike"), "CAR" to listOf("Car", "SUV"),
    "VAN" to listOf("Van", "Pickup"), "TRUCK" to listOf("Small truck", "Medium truck", "Heavy truck"))
internal val OPERATOR_SERVICES = mapOf("CYCLIST" to listOf("parcels"), "MOTORCYCLE" to listOf("parcels"), "CAR" to listOf("passenger", "parcels"),
    "VAN" to listOf("parcels", "cargo", "passenger"), "TRUCK" to listOf("cargo", "passenger"))
private val OPERATOR_HINT = mapOf("CYCLIST" to "Light parcels up to 5 kg · no licence needed", "MOTORCYCLE" to "Parcels up to 15 kg · licence needed",
    "CAR" to "Passenger rides (Ordinary or Luxury) and parcels", "VAN" to "Parcels from 5 kg and cargo · tonnage", "TRUCK" to "Cargo · tonnage, open, container or refrigerated")
private val OPERATOR_ICON = mapOf("CYCLIST" to Icons.Outlined.PedalBike, "MOTORCYCLE" to Icons.Outlined.TwoWheeler, "CAR" to Icons.Outlined.DirectionsCar,
    "VAN" to Icons.Outlined.AirportShuttle, "TRUCK" to Icons.Outlined.LocalShipping)

/** The first question for a rider: what type of service they'll provide. Everything after adapts to it. */
@Composable
private fun OperatorTypePicker(s: RegState) {
    H("Are you riding or driving? Choose your vehicle type", 14)
    OPERATOR_TYPES.chunked(2).forEach { row -> Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        row.forEach { (k, label) ->
            val on = s["operatorType"] == k
            Column(Modifier.weight(1f).background(if (on) Selo.RedTint else Color.White, RoundedCornerShape(12.dp))
                .border(1.6.dp, if (on) Selo.Red else Selo.Line, RoundedCornerShape(12.dp)).clickable {
                    s.set("operatorType", k); s.set("vehicleType", OPERATOR_VEHICLES.getValue(k).first())
                    s.chips["services"] = OPERATOR_SERVICES.getValue(k).take(1).toSet() }.padding(12.dp)) {
                Icon(OPERATOR_ICON.getValue(k), null, tint = Selo.Red, modifier = Modifier.size(28.dp))
                Text(label, fontWeight = FontWeight.ExtraBold, color = if (on) Selo.Red else Selo.Ink)
                Text(OPERATOR_HINT.getValue(k), fontSize = 11.sp, color = Selo.Mute)
            }
        }
        if (row.size == 1) Spacer(Modifier.weight(1f))
    } }
    Spacer(Modifier.height(6.dp))
}

@Composable
private fun RiderLicence(s: RegState) {
    if (!isCyclist(s)) {
        H("Driver's licence", 14)
        if (licenceIsId(s)) NoteBox("Your licence photos from the first page are used here. No need to add them again.", Tone.OK, Icons.Outlined.CheckCircle)
        else DocGrid(s, listOf("licenceFront" to "Licence front", "licenceBack" to "Licence back"))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            F(s, "licenceClass", "Licence class *", m = Modifier.weight(1f), ph = when (s["operatorType"]) { "MOTORCYCLE" -> "A"; "TRUCK" -> "C"; else -> "B" })
            DateField(s, "licenceExpiry", "Expiry date *", Modifier.weight(1f))
        }
        // The classes that cover this vehicle type (functions/src/mobility/model.ts DEFAULT_LICENCE_CLASSES); any other can be typed.
        LICENCE_CLASSES[s["operatorType"]]?.let { list -> Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            list.forEach { (c, hint) -> SeloChip("$c · $hint", s["licenceClass"].equals(c, true)) { s.set("licenceClass", c) } } } }
        if (licenceIsId(s)) LaunchedEffect(Unit) { if (s["licenceNumber"].isBlank()) s.set("licenceNumber", s["idNumber"]) }
        F(s, "licenceNumber", "Licence number", ph = "As printed on the licence")
        Sub("We remind you before it expires. Requests that need it stop when it has expired.")
    } else NoteBox("Cyclists don't need a driving licence. We only need your photo and ID.", Tone.OK, Icons.Outlined.CheckCircle)
    H("Profile photo", 14)
    val pick = rememberSelfieCapture { s.docs["portrait"] = it; s.autosave() }
    Row(verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(80.dp).background(if ("portrait" in s.docs) Selo.Green else Color(0xFFE9E3DC), CircleShape)
            .border(2.5.dp, Selo.Red, CircleShape).clickable { pick() }, contentAlignment = Alignment.Center) {
            Icon(if ("portrait" in s.docs) Icons.Outlined.Check else Icons.Outlined.Face, null, tint = if ("portrait" in s.docs) Color.White else Selo.Ink, modifier = Modifier.size(34.dp))
        }
        Spacer(Modifier.width(14.dp))
        Column { Text("Buyers and sellers see this", fontWeight = FontWeight.Bold); Sub("✓ Face clearly visible\n✓ Plain background\n✗ No hats or sunglasses") }
    }
    NoteBox("Photos are compressed to under 1 MB before upload. Our team checks the face matches your NRC.")
}

/** Licence classes asked for each vehicle type (none for bicycles). */
/** Van and truck bodies (functions/src/mobility/model.ts BODY_TYPES). */
internal val BODY_TYPES = listOf("OPEN" to "Normal (open / flatbed)", "CONTAINER" to "Container", "REFRIGERATED" to "Refrigerated")
/** Problem with the tonnage / body type of a van or truck (null = fine or not needed). */
internal fun cargoVehicleProblem(s: RegState): String? {
    if (s["operatorType"] != "VAN" && s["operatorType"] != "TRUCK") return null
    val t = s["capacityTonnes"].replace(',', '.').toDoubleOrNull()
    if (t == null || t <= 0 || t > 40) return "Enter the load capacity in tonnes (for example 1.5)."
    return if (s["bodyType"] !in BODY_TYPES.map { it.first }) "Choose the body type: normal, container or refrigerated." else null
}
internal val LICENCE_CLASSES = mapOf("MOTORCYCLE" to listOf("A" to "motorcycle", "A1" to "light motorcycle"), "CAR" to listOf("B" to "car"),
    "VAN" to listOf("B" to "light van", "C1" to "medium goods"), "TRUCK" to listOf("C1" to "medium truck", "C" to "heavy truck", "CE" to "truck with trailer"))

/** Vehicles beyond motorbike/bicycle, matching the server's rider vehicle list (functions/src/tariffs.ts RIDER_VEHICLES). */
val RIDER_LARGE_VEHICLES = listOf("Car", "SUV", "Pickup", "Van", "Small truck", "Medium truck", "Heavy truck")

@Composable
private fun RiderVehicle(s: RegState) {
    val type = s["operatorType"]
    if (type.isNotBlank()) {
        val list = OPERATOR_VEHICLES.getValue(type)
        H("Your vehicle", 14)
        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            list.forEach { v -> SeloChip(v, s["vehicleType"].ifBlank { list.first() } == v) { s.set("vehicleType", v) } }
        }
        if (type != "CYCLIST") {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) { F(s, "make", "Make *", m = Modifier.weight(1f), ph = "Toyota"); F(s, "model", "Model *", m = Modifier.weight(1f), ph = "Corolla") }
            F(s, "plate", "Number plate *", ph = "ABC 1234 ZM")
            if (type == "VAN" || type == "TRUCK") {
                // Tonnage and body type: cargo bookings for that weight and body only go to vehicles that match.
                F(s, "capacityTonnes", "Load capacity (tonnes) *", kb = KeyboardType.Decimal, ph = if (type == "VAN") "e.g. 1.5" else "e.g. 8")
                Text("Body type *", fontWeight = FontWeight.Bold, fontSize = 13.sp)
                Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    BODY_TYPES.forEach { (k, label) -> SeloChip(label, s["bodyType"] == k) { s.set("bodyType", k) } }
                }
                Sub("Container and refrigerated loads only go to vehicles with that body. Normal loads can go on any body.")
            }
            DocGrid(s, listOf("vehicle" to "Vehicle photo *", "blueBook" to "Registration (blue book) *", "insurance" to "Insurance certificate", "roadworthy" to "Roadworthiness"))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                DateField(s, "insuranceExpiry", if (wantsPassengers(s)) "Insurance expiry *" else "Insurance expiry", Modifier.weight(1f))
                DateField(s, "roadworthyExpiry", "Roadworthy expiry", Modifier.weight(1f))
            }
        } else DocGrid(s, listOf("vehicle" to "Bicycle photo (optional)"))
        RiderServicesPicker(s)
        NoteBox("Each service is approved separately after our team checks your documents. Changing your vehicle later sends it back for re-verification.")
        return
    }
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        listOf("Motorbike" to "Up to 10 km jobs", "Bicycle" to "Short trips, up to 4 km").forEach { (v, sub) ->
            val on = s["vehicleType"].ifBlank { "Motorbike" } == v
            Column(Modifier.weight(1f).background(if (on) Selo.RedTint else Color.White, RoundedCornerShape(12.dp))
                .border(1.6.dp, if (on) Selo.Red else Selo.Line, RoundedCornerShape(12.dp)).clickable { s.set("vehicleType", v) }.padding(12.dp),
                horizontalAlignment = Alignment.CenterHorizontally) {
                Icon(if (v == "Motorbike") Icons.Outlined.TwoWheeler else Icons.Outlined.PedalBike, null, tint = Selo.Red, modifier = Modifier.size(30.dp))
                Text(v, fontWeight = FontWeight.ExtraBold, color = if (on) Selo.Red else Selo.Ink); Text(sub, fontSize = 11.sp, color = Selo.Mute)
            }
        }
    }
    // Larger vehicles take bigger loads (delivery tariffs by vehicle category); a buyer who books one is matched to these riders.
    Text("Or a larger vehicle", fontWeight = FontWeight.Bold, fontSize = 13.sp)
    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        RIDER_LARGE_VEHICLES.forEach { v -> SeloChip(v, s["vehicleType"] == v) { s.set("vehicleType", v) } }
    }
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) { F(s, "make", "Make", m = Modifier.weight(1f), ph = "Honda"); F(s, "model", "Model", m = Modifier.weight(1f), ph = "CB125") }
    F(s, "plate", "Number plate", ph = "ABC 1234 ZM")
    DocGrid(s, listOf("vehicle" to "Vehicle photo", "blueBook" to "Blue book"))
    RiderServicesPicker(s)
    NoteBox("Changing your vehicle later sends it back for re-verification.")
}

private val PASSENGER_VEHICLES = setOf("Car", "SUV", "Van") // motorbikes never carry passengers
private val CARGO_VEHICLES = setOf("Pickup", "Van", "Small truck", "Medium truck", "Heavy truck")
/** What this vehicle can do: passengers, small parcels, larger cargo (the server applies the same limits). */
private fun riderCan(v: String) = Triple(v in PASSENGER_VEHICLES, v !in CARGO_VEHICLES || v == "Van" || v == "Pickup", v in CARGO_VEHICLES)

/** Services chosen at sign-up, limited to what the vehicle can do. Parcels are on by default. */
internal fun riderServicesOf(s: RegState): Map<String, Any?> {
    val v = s["vehicleType"].ifBlank { "Motorbike" }
    val (p, d, c) = riderCan(v)
    val on = s.chips["services"] ?: setOf("parcels")
    val allowed = OPERATOR_SERVICES[s["operatorType"]]
    val services = mapOf("passenger" to (p && "passenger" in on), "parcels" to (d && "parcels" in on), "cargo" to (c && "cargo" in on))
        .mapValues { (k, x) -> x && (allowed == null || k in allowed) }
    val cls = s["passengerClass"].takeIf { it == "luxury" } ?: "ordinary"
    // requestedServices: each one is reviewed and approved on its own (PENDING until then).
    return mapOf("services" to services, "requestedServices" to services.filterValues { it }.keys.toList(),
        "passengerClass" to if (services["passenger"] == true && v != "Motorbike") cls else null)
}

@Composable
private fun RiderServicesPicker(s: RegState) {
    val v = s["vehicleType"].ifBlank { "Motorbike" }
    val (p0, d0, c0) = riderCan(v)
    val allowed = OPERATOR_SERVICES[s["operatorType"]]
    val p = p0 && (allowed == null || "passenger" in allowed); val d = d0 && (allowed == null || "parcels" in allowed); val c = c0 && (allowed == null || "cargo" in allowed)
    val on = s.chips["services"] ?: setOf("parcels")
    H("Services you want to offer", 14)
    if (p && v in setOf("Motorbike", "Van", "Pickup")) Sub("Passenger rides by ${v.lowercase()} need your country to allow them; you can ask now and we'll review it.")
    SeloCard(padding = 6.dp) {
        if (p) SwitchRow("Passenger rides", "passenger" in on, { s.chips["services"] = if (it) on + "passenger" else on - "passenger" },
            sub = if (v == "Motorbike") "Carry one passenger (Bike rides)" else "Carry passengers booked through Book a Ride")
        if (d) SwitchRow("Small parcels", "parcels" in on, { s.chips["services"] = if (it) on + "parcels" else on - "parcels" },
            sub = if (v == "Bicycle") "Light parcels up to 5 kg on short trips" else "Parcels up to 30 kg")
        if (c) SwitchRow("Larger cargo", "cargo" in on, { s.chips["services"] = if (it) on + "cargo" else on - "cargo" }, sub = "Loads from 30 kg, priced by vehicle size")
    }
    if (p && v != "Motorbike" && "passenger" in on) {
        H("Type of car: Ordinary or Luxury", 14)
        val cur = s["passengerClass"].takeIf { it == "luxury" } ?: "ordinary"
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            listOf("ordinary" to "Ordinary", "luxury" to "Luxury").forEach { (id, label) ->
                SeloChip(label, cur == id) { s.set("passengerClass", id) }
            }
        }
        Sub("Your class is confirmed when your vehicle is checked. Luxury needs a recent, premium vehicle.")
    }
}

@Composable
private fun RiderArea(s: RegState) {
    AddressPage(s, "", emptyList(), "Nearest landmark")
    H("When can you ride?", 14)
    SeloCard(padding = 6.dp) {
        listOf("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun").forEach { d ->
            SwitchRow(d, s.hours[d] == true, { s.hours[d] = it }, sub = if (s.hours[d] == true) (if (d == "Sat") "08:00 – 16:00" else "06:00 – 18:00") else "Off")
        }
    }
    Sub("Only cities activated by SeloNaChipa are offered. Delivery zones are chosen after approval.")
}

@Composable
private fun RiderTerms(s: RegState) {
    val cfg by LocalAppState.current.config.collectAsState()
    selo.Nachipa01.ui.screens.account.LegalLinks(listOf(selo.Nachipa01.ui.screens.account.LegalDoc.TERMS, selo.Nachipa01.ui.screens.account.LegalDoc.RIDER_AGENT, selo.Nachipa01.ui.screens.account.LegalDoc.PRIVACY))
    Tick(s, "terms", "I accept the Terms of Use, Rider and Agent Terms and Privacy Policy, including live location sharing only during deliveries")
    Tick(s, "fund", "I understand ${cfg.socialFundPct}% of each delivery fee goes to my locked Social Fund, released to me every ${cfg.socialFundMilestoneDeliveries} deliveries")
    Tick(s, "withdrawFee", "Withdrawals cost K ${cfg.riderWithdrawalFee.toInt()}; minimum payout K ${cfg.minWithdrawal.toInt()}")
    ReferralField(s)
}

/** Growth Network: invitation code (filled in from an invitation link when there is one). Optional; never blocks sign-up. */
@Composable private fun ReferralField(s: RegState) {
    LaunchedEffect(Unit) { if (s["referral"].isBlank()) selo.Nachipa01.domain.GrowthAttribution.code?.let { s.set("referral", it) } }
    F(s, "referral", "Invitation, referral or partner code (optional)", ph = "e.g. SNAB2C3D or PZM-7KQ3XD")
    Text("If someone invited you, enter their code. It links you to them once and can't be changed later. Joining is always free.", color = Selo.Mute, fontSize = 12.sp)
    // A SeloNaChipa partner's code: show who the customer will be connected to (the partner who supports them).
    val app = LocalAppState.current
    val code = s["referral"]
    var partner by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(code) {
        partner = null
        if (selo.Nachipa01.domain.PartnerCode.isPartnerCode(code)) {
            val r = runCatching { app.backend.growth("auth_partnerPreview", mapOf("code" to selo.Nachipa01.domain.PartnerCode.normalise(code))) }.getOrNull()
            partner = if (r?.get("valid") == true) r["name"]?.toString() else ""
        }
    }
    partner?.let { Text(if (it.isNotBlank()) "You'll be connected to $it, your local SeloNaChipa partner for help and support." else "This partner code isn't active. You can still sign up without it.",
        color = if (it.isNotBlank()) Selo.Green else Selo.Mute, fontSize = 13.sp, fontWeight = FontWeight.SemiBold) }
}
