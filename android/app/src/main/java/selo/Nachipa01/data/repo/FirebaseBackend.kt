package selo.Nachipa01.data.repo

import android.net.Uri
import com.google.firebase.FirebaseApp
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.database.FirebaseDatabase
import com.google.firebase.database.ServerValue
import com.google.firebase.firestore.DocumentSnapshot
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.PersistentCacheSettings
import com.google.firebase.firestore.Query
import com.google.firebase.firestore.firestoreSettings
import com.google.firebase.functions.FirebaseFunctions
import com.google.firebase.functions.FirebaseFunctionsException
import com.google.firebase.storage.FirebaseStorage
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.emitAll
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.onStart
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.coroutines.awaitAll
import selo.Nachipa01.BuildConfig
import selo.Nachipa01.data.model.*
import java.util.UUID
import selo.Nachipa01.data.events.BehaviourEvent
import selo.Nachipa01.data.events.Keys
import com.google.firebase.firestore.FieldValue
import com.google.firebase.firestore.SetOptions

/**
 * Production backend: Firebase project Mabala, named Firestore database
 * [BuildConfig.FIRESTORE_DB_ID]. Money, roles, PINs and config are only ever written by
 * Cloud Functions (see /functions); the app reads them through live listeners.
 */
private val AUTO_ROUTED = Regex("^(hire|svc|ev)_.*")

class FirebaseBackend(app: FirebaseApp) : Backend {
    override val isDemo = false

    // Each service is created when first used (at app start: on a background thread), so none of them holds up the first screen.
    // App Check is installed in SeloApp before any of these exist.
    private val auth by lazy { FirebaseAuth.getInstance(app) }
    private val db by lazy { FirebaseFirestore.getInstance(app, BuildConfig.FIRESTORE_DB_ID).apply {
        firestoreSettings = firestoreSettings { setLocalCacheSettings(PersistentCacheSettings.newBuilder().build()) }
    } }
    private val functions by lazy { FirebaseFunctions.getInstance(app, BuildConfig.FUNCTIONS_REGION) }
    init { selo.Nachipa01.data.log.ActivityLog.init { functions } }
    /** Automotive (car hire, services, EV) runs in its own region: see functions/src/autoApi.ts. */
    private val autoFunctions by lazy { FirebaseFunctions.getInstance(app, "europe-west1") }
    private val storage by lazy { FirebaseStorage.getInstance(app).apply {
        // Without a signal the defaults keep a photo "uploading" for 10 minutes per try. Give up sooner and say why.
        maxUploadRetryTimeMillis = 60_000; maxOperationRetryTimeMillis = 30_000
    } }
    private val rtdb by lazy { FirebaseDatabase.getInstance(app, BuildConfig.RTDB_URL) }
    private val screens = ScreenCache(app.applicationContext)
    private val savedSession = SavedSession(app.applicationContext)

    /** Every direct write goes through this: see [saved]. */
    private suspend fun <T> com.google.android.gms.tasks.Task<T>.kept() = saved { selo.Nachipa01.data.log.ActivityLog.error("save_refused", it.message) }

    private var session: SessionUser? = null
    override fun currentUser() = session

    /** AI and media calls run longer than the 70 s default: wait as long as the server allows them. */
    private val SLOW_CALLS = mapOf("motion_create" to 60L, "ad_generate" to 150L, "listing_runAiPipeline" to 75L, "studio_start" to 120L, "listing_publish" to 90L,
        "auto_generateAd" to 180L, "fashion_enhance" to 120L, "motion_applyLocal" to 120L, "auto_vehiclePromo" to 120L, "re_listingPromo" to 120L, "account_deletion" to 300L)

    private suspend fun call(name: String, data: Map<String, Any?>): Map<*, *> = try {
        val c = (if (name == "auto_api" || name == "ads_api" || name == "order_api" || name == "account_deletion") autoFunctions.getHttpsCallable(name).apply { setTimeout(120, java.util.concurrent.TimeUnit.SECONDS) }
            else functions.getHttpsCallable(name)).apply { SLOW_CALLS[name]?.let { setTimeout(it, java.util.concurrent.TimeUnit.SECONDS) } }
        c.call(data).await().getData() as? Map<*, *> ?: emptyMap<String, Any>()
    } catch (e: FirebaseFunctionsException) {
        if (name != "app_logEvents") selo.Nachipa01.data.log.ActivityLog.error(name, "${e.code}: ${e.message}")
        throw BackendException(when {
            // A timeout is not a lost connection: say so, so people don't keep checking their data.
            e.code == FirebaseFunctionsException.Code.DEADLINE_EXCEEDED -> "This is taking longer than usual. Please try again in a moment."
            e.cause is java.io.IOException -> NETWORK_ERROR
            // The server answered "busy, try again" in its own words: that isn't a lost connection either.
            e.code == FirebaseFunctionsException.Code.UNAVAILABLE -> e.message?.takeIf { it.contains(' ') } ?: NETWORK_ERROR
            else -> e.message ?: "Something went wrong. Please try again."
        })
    } catch (e: java.io.IOException) { throw BackendException(NETWORK_ERROR) }

    private fun DocumentSnapshot.toSession(): SessionUser = SessionUser(
        uid = id,
        role = Role.from(getString("role")),
        firstName = getString("firstName") ?: "",
        fullName = getString("fullName") ?: "",
        msisdn = getString("msisdn") ?: "",
        status = AccountStatus.from(getString("accountStatus")),
        area = getString("area") ?: "",
        storeName = getString("storeName") ?: "",
        photoUrl = getString("photoUrl"), bannerUrl = getString("coverUrl"),
        vehicle = getString("vehicle") ?: "",
        memberSince = getString("memberSince") ?: "",
        countryCode = getString("countryCode") ?: "ZM", currency = getString("currency") ?: "ZMW",
    ).also { selo.Nachipa01.domain.Fees.currency = it.currency }

    private val bg = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.SupervisorJob() + kotlinx.coroutines.Dispatchers.IO)
    init { bg.launch { runCatching { auth } } }   // the first screen depends on it: started before anything else

    /** Opens the session; push registration runs in the background so it never delays the first screen. */
    private suspend fun loadSession(uid: String): SessionUser =
        db.collection("users").document(uid).get().await().toSession().also { session = it; savedSession.save(it); bg.launch { registerPushToken() }
            if (it.countryCode == "ZM") selo.Nachipa01.domain.Cities.useCountry(null, null) else bg.launch { loadCountryOptions() } }

    /** Outside Zambia: the country's service cities (Zones & cities) and what's switched on there. */
    private suspend fun loadCountryOptions() = runCatching {
        val r = call("geo_serviceCities", emptyMap())
        val cc = r["countryCode"] as? String ?: "ZM"
        val ex = r["extras"] as? Map<*, *> ?: emptyMap<String, Any>()
        val cities = (r["cities"] as? List<*>).orEmpty().mapNotNull { it as? Map<*, *> }.map { c ->
            selo.Nachipa01.domain.City(c["id"] as String, c["name"] as String, "", (c["lat"] as Number).toDouble(), (c["lng"] as Number).toDouble(),
                (c["radiusKm"] as Number).toDouble(), (c["neighbourhoods"] as? List<*>).orEmpty().map { it.toString() })
        }
        selo.Nachipa01.domain.Cities.useCountry(cities, selo.Nachipa01.domain.LocalOptions(countryCode = cc, parcelsOpen = r["parcelsOpen"] == true,
            restaurants = ex["restaurants"] == true, pickupSms = ex["pickupSms"] == true, pickupSmsFeeMinor = (ex["pickupSmsFeeMinor"] as? Number)?.toLong(),
            coupons = ex["coupons"] == true, growth = ex["growth"] == true))
    }

    /**
     * Sends this phone's FCM token to the server once a user is signed in. FCM usually issues the token on first launch,
     * before login, when the callable rejects an unauthenticated caller, so it must be sent again here.
     */
    private suspend fun registerPushToken() {
        runCatching {
            val token = com.google.firebase.messaging.FirebaseMessaging.getInstance().token.await()
            functions.getHttpsCallable("user_registerFcmToken").call(mapOf("token" to token, "jobAlerts" to true)).await() // this version rings for new jobs
            com.google.firebase.messaging.FirebaseMessaging.getInstance().subscribeToTopic("config-updates").await()
        }
    }

    /**
     * App start: use the profile saved on the phone straight away (no network wait), then refresh it from the server
     * in the background. Falls back to the server read the first time.
     */
    override fun lastSignedOut() = savedSession.signedOut
    /** Settings and adverts wait (at most 2 s) until the first screen has its answer, so opening the database never competes with it. */
    private val firstAnswer = kotlinx.coroutines.CompletableDeferred<Unit>()
    private suspend fun afterFirstAnswer() { kotlinx.coroutines.withTimeoutOrNull(2_000) { firstAnswer.await() } }
    override suspend fun restoreSession(): SessionUser? = try { readSession() } finally { firstAnswer.complete(Unit) }
    private suspend fun readSession(): SessionUser? = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
        if (auth.currentUser == null) { savedSession.clear(); screens.clear() }   // signed out some other way (e.g. account deleted): keep nothing
        auth.currentUser?.uid?.let { uid ->
        // Firebase still decides who is signed in; the saved copy only spares opening the Firestore cache before the first screen.
        savedSession.load(uid)?.let { s ->
            session = s; selo.Nachipa01.domain.Fees.currency = s.currency
            bg.launch { runCatching { loadSession(uid) } }
            return@withContext s
        }
        val cached = runCatching { db.collection("users").document(uid).get(com.google.firebase.firestore.Source.CACHE).await() }.getOrNull()
        if (cached?.exists() == true) cached.toSession().also { session = it; bg.launch { runCatching { loadSession(uid) } } }
        else runCatching { loadSession(uid) }.getOrNull()
    } }

    override fun config(): Flow<PlatformConfig> =
        kotlinx.coroutines.flow.flow { afterFirstAnswer(); emitAll(db.collection("platformConfig").document("default").live()) }.flowOn(kotlinx.coroutines.Dispatchers.IO)
            .map { PlatformConfig.fromMap(it.data ?: emptyMap()) }
            .catch { emit(PlatformConfig()) }

    /**
     * Only what the server says right now counts: a copy from the phone's cache, no connection, a missing document or a
     * refused read all mean "no limit", so nobody is locked out because of a setting that can't be checked.
     */
    override fun updatePolicy(): Flow<selo.Nachipa01.domain.UpdatePolicy> = kotlinx.coroutines.flow.callbackFlow {
        val reg = db.collection("platformConfig").document("appVersion")
            .addSnapshotListener(com.google.firebase.firestore.MetadataChanges.INCLUDE) { s, _ ->
                trySend(if (s == null || s.metadata.isFromCache) selo.Nachipa01.domain.UpdatePolicy.NONE else selo.Nachipa01.domain.UpdatePolicy.from(s.data))
            }
        awaitClose { reg.remove() }
    }

    override fun adverts(): Flow<List<Advert>> =
        kotlinx.coroutines.flow.flow { afterFirstAnswer(); emitAll(db.collection("contentBlocks").whereEqualTo("type", "advert").whereEqualTo("active", true)
            .orderBy("slot").limit(10).live()) }.flowOn(kotlinx.coroutines.Dispatchers.IO)
            .map { qs ->
                qs.documents.map { d ->
                    val link = d.get("link") as? Map<*, *>
                    Advert(
                        id = d.id, title = d.getString("title") ?: "", seller = d.getString("seller") ?: "",
                        priceNgwee = d.getLong("priceNgwee") ?: 0, cta = d.getString("cta") ?: "Shop now",
                        category = d.getString("category") ?: "produce",
                        colorA = (d.getLong("colorA") ?: 0xFF7A0016), colorB = (d.getLong("colorB") ?: 0xFFE2334D),
                        listingId = d.getString("listingId"),
                        layout = d.getString("layout") ?: "split", ink = d.getLong("ink") ?: 0xFFFFFFFF,
                        accent = d.getLong("accent") ?: 0xFFFFFFFF, accentInk = d.getLong("accentInk") ?: 0xFF1A1A2E,
                        imageUrl = d.getString("imageUrl"), badge = d.getString("badge") ?: "", priceText = d.getString("priceText"),
                        businessType = d.getString("businessType"),
                        linkKind = link?.get("kind") as? String, linkId = link?.get("id") as? String, linkUrl = link?.get("url") as? String,
                        placements = (d.get("placements") as? List<*>)?.filterIsInstance<String>() ?: listOf("welcome", "home"),
                        endsAtMs = d.getLong("endsAtMs"),
                    )
                }
            }.catch { emit(emptyList()) }

    /** Never empty: the built-in 12-question bank is used if Firestore can't be read (e.g. before login or seeding). */
    override suspend fun questionBank(): List<SecurityQuestion> = selo.Nachipa01.domain.SecurityQuestions.merge(
        runCatching {
            db.collection("securityQuestionBank").whereEqualTo("active", true).get().await()
                .documents.map { SecurityQuestion(it.id, it.getString("text_en") ?: "") }
        }.getOrDefault(emptyList())
    )

    override suspend fun login(msisdn: String, pin: String): SessionUser {
        val log = selo.Nachipa01.data.log.ActivityLog
        log.setMsisdn(msisdn)
        log.action("login_attempt")
        val fix = selo.Nachipa01.ui.components.LastFix.fresh(600_000)
        val res = call("auth_loginWithPin", mapOf("msisdn" to msisdn, "pin" to pin, "location" to fix?.let { mapOf("lat" to it.first, "lng" to it.second) }))
        // Each later step is logged separately, so a failure after the PIN check shows exactly where it stopped.
        runCatching { auth.signInWithCustomToken(res["token"] as String).await() }
            .onFailure { log.error("login_sign_in", "${it.javaClass.simpleName}: ${it.message}"); throw BackendException("We couldn't sign you in (${it.message}). Try again.") }
        val s = runCatching { loadSession(auth.currentUser!!.uid) }
            .onFailure { log.error("login_load_profile", "${it.javaClass.simpleName}: ${it.message}") }.getOrThrow()
        log.action("login_ok", s.role.name)
        return s
    }

    override suspend fun register(req: RegistrationRequest, onProgress: (String) -> Unit): SessionUser {
        // Sellers and agents pay the registration fee first; the account is created when Lipila confirms it.
        val token: String = if (req.pendingRegId != null) {
            if (req.retryPayment) {
                onProgress("Sending a new payment prompt")
                val r = call("auth_retryRegistrationPayment", mapOf("regId" to req.pendingRegId, "pin" to req.pin, "walletMsisdn" to req.feeWallet))
                if (r["status"] == "PAYMENT_FAILED") throw RegistrationPendingException(req.pendingRegId, r["message"] as? String ?: "The payment couldn't start. Try again.", true)
            }
            awaitRegistration(req.pendingRegId, req.pin, req.feeWallet ?: req.payoutWallet ?: req.msisdn, onProgress)
        } else {
            onProgress("Creating your account")
            val res = try {
                call("auth_register", mapOf(
                    "role" to req.role.name, "msisdn" to req.msisdn, "pin" to req.pin, "otpToken" to req.otpToken,
                    "questions" to req.questions.map { mapOf("questionId" to it.questionId, "answer" to it.answer) },
                    "profile" to req.profile, "payoutWallet" to req.payoutWallet, "referralCode" to req.referralCode,
                    "acceptedTermsVersion" to req.acceptedTermsVersion, "feeWallet" to req.feeWallet,
                    "growthToken" to selo.Nachipa01.domain.GrowthAttribution.token, "deviceId" to selo.Nachipa01.domain.GrowthAttribution.deviceId,
                ))
            } catch (e: BackendException) {
                if (e.message?.contains("SMS code") == true) throw OtpRequiredException(e.message!!) else throw e
            }
            if (res["pending"] == true) {
                val regId = res["regId"] as String
                if (res["status"] == "PAYMENT_FAILED") throw RegistrationPendingException(regId, res["message"] as? String ?: "The payment couldn't start. Try again.", true)
                awaitRegistration(regId, req.pin, res["walletMsisdn"] as? String ?: req.msisdn, onProgress)
            } else res["token"] as String
        }
        auth.signInWithCustomToken(token).await()
        val uid = auth.currentUser!!.uid
        // Public images (profile picture, logo, shop banner) go to profiles/ and onto the account; the rest are private KYC.
        // The account exists now: an upload problem must not undo it. Missing documents can be uploaded later
        // from the pending screen, and the account is already in the KYC queue.
        runCatching { uploadRegistrationMedia(uid, req.kycDocs, onProgress) }.onFailure { onProgress("Account created — upload your documents from the next screen") }
        return loadSession(uid)
    }

    private val JPEG = com.google.firebase.storage.StorageMetadata.Builder().setContentType("image/jpeg").build()

    /** Waits (up to 3 minutes) for the fee to be approved; returns a sign-in token once the account exists. */
    private suspend fun awaitRegistration(regId: String, pin: String, wallet: String, onProgress: (String) -> Unit): String {
        val shown = selo.Nachipa01.domain.Validation.maskMsisdn(selo.Nachipa01.domain.Validation.normaliseMsisdn(wallet) ?: wallet)
        val until = System.currentTimeMillis() + 180_000
        while (System.currentTimeMillis() < until) {
            onProgress("Approve the registration fee prompt on $shown with your PIN")
            kotlinx.coroutines.delay(3_000)
            val r = runCatching { call("auth_registrationStatus", mapOf("regId" to regId, "pin" to pin)) }.getOrNull() ?: continue
            when (r["status"]) {
                "COMPLETED" -> { onProgress("Payment confirmed — creating your account"); return r["token"] as String }
                "PAYMENT_FAILED", "EXPIRED" -> throw RegistrationPendingException(regId, r["message"] as? String ?: "The payment wasn't completed.", true)
                "FAILED" -> throw BackendException(r["message"] as? String ?: "We couldn't create your account.")
            }
        }
        throw RegistrationPendingException(regId, "We haven't received the payment confirmation yet. If you approved it, tap Check payment; otherwise send a new prompt.", false)
    }

    private suspend fun uploadRegistrationMedia(uid: String, docs: Map<String, Uri>, onProgress: (String) -> Unit) {
        val public = setOf("profilePhoto", "logo", "shopBanner")
        docs.filterKeys { it in public }.takeIf { it.isNotEmpty() }?.let { pics ->
            onProgress("Uploading your pictures")
            val urls = pics.mapValues { (key, uri) -> val ref = storage.reference.child("profiles/$uid/$key-${UUID.randomUUID()}.jpg"); ref.putPhoto(uri); ref.downloadUrl.await().toString() }
            val upd = buildMap<String, Any> { (urls["logo"] ?: urls["profilePhoto"])?.let { put("photoUrl", it) }; urls["shopBanner"]?.let { put("coverUrl", it) } }
            if (upd.isNotEmpty()) runCatching { db.collection("users").document(uid).update(upd).kept() }
        }
        val kyc = docs.filterKeys { it !in public }
        if (kyc.isNotEmpty()) {
            onProgress("Uploading documents")
            val paths = kyc.mapValues { (key, uri) ->
                val ref = storage.reference.child("kyc/$uid/$key-${UUID.randomUUID()}.jpg")
                ref.putPhoto(uri); ref.path
            }
            call("auth_submitKyc", mapOf("documents" to paths))
        }
    }

    /** Pending sellers, agents and riders upload (or replace) their identity documents; they go to the KYC queue. */
    override suspend fun submitKycDocuments(docs: Map<String, Uri>, onProgress: (String) -> Unit) {
        val uid = uid() ?: throw BackendException("Please log in again.")
        onProgress("Uploading documents")
        val paths = docs.mapValues { (key, uri) -> val ref = storage.reference.child("kyc/$uid/$key-${UUID.randomUUID()}.jpg"); ref.putPhoto(uri); ref.path }
        call("auth_submitKyc", mapOf("documents" to paths))
    }

    override suspend fun recoveryQuestions(msisdn: String): List<SecurityQuestion>? {
        val res = call("auth_getRecoveryQuestions", mapOf("msisdn" to msisdn))
        if (res["hasQuestions"] == false) return null
        @Suppress("UNCHECKED_CAST")
        return (res["questions"] as? List<Map<String, String>>)?.map { q ->
            val id = q["id"]!!
            SecurityQuestion(id, q["text"]?.takeIf { it.isNotBlank() && it != id } ?: selo.Nachipa01.domain.SecurityQuestions.textFor(id))
        }
    }

    override suspend fun verifyAnswers(msisdn: String, answers: List<QuestionAnswer>): String =
        call("auth_verifySecurityAnswers", mapOf("msisdn" to msisdn,
            "answers" to answers.map { mapOf("questionId" to it.questionId, "answer" to it.answer) }))["resetToken"] as String

    override suspend fun resetPin(resetToken: String, newPin: String) {
        call("auth_resetPin", mapOf("resetToken" to resetToken, "pin" to newPin))
    }

    override suspend fun restaurantApply(payload: Map<String, Any?>): String = call("restaurant_apply", payload)["orgId"] as String
    @Suppress("UNCHECKED_CAST")
    override suspend fun restaurantMine(): RestaurantMine = call("restaurant_mine", emptyMap()).let { r ->
        RestaurantMine(
            (r["orgs"] as? List<Map<String, Any?>> ?: emptyList()).map { o -> OrgSummary(o["orgId"] as String, o["name"] as? String ?: "", o["status"] as? String ?: "",
                o["role"] as? String ?: "", o["hqUrl"] as? String, o["proposedSlug"] as? String, o["reviewNote"] as? String) },
            (r["invites"] as? List<Map<String, Any?>> ?: emptyList()).map { i -> OrgInvite(i["inviteId"] as String, i["orgName"] as? String ?: "", i["role"] as? String ?: "") })
    }
    @Suppress("UNCHECKED_CAST")
    override suspend fun domainCheck(slug: String, city: String?): DomainCheck = call("domain_check", mapOf("slug" to slug, "city" to city)).let { r ->
        DomainCheck(r["slug"] as? String ?: slug, r["available"] == true, r["problem"] as? String, (r["suggestions"] as? List<String>) ?: emptyList(), r["host"] as? String ?: "")
    }
    override suspend fun staffAccept(inviteId: String): String = call("staff_accept", mapOf("inviteId" to inviteId))["orgId"] as String
    @Suppress("UNCHECKED_CAST")
    override suspend fun fleetMine(): Map<String, Any?> = call("fleet_mine", emptyMap()) as Map<String, Any?>
    override suspend fun fleetRespond(inviteId: String, accept: Boolean) { call("fleet_respond", mapOf("inviteId" to inviteId, "accept" to accept)) }
    override suspend fun fleetLeave() { call("fleet_leave", emptyMap()) }

    override suspend fun lookupWallet(msisdn: String): selo.Nachipa01.domain.Payout.Lookup =
        call("wallet_lookup", mapOf("msisdn" to msisdn)).let { r ->
            val name = (r["holderName"] as? String)?.takeIf { it.isNotBlank() }
            selo.Nachipa01.domain.Payout.Lookup(name, r["status"] as? String ?: if (name != null) "found" else "unavailable", r["message"] as? String)
        }

    override suspend fun logout() {
        selo.Nachipa01.push.RiderOnlineService.stop(appContext) // the background online service ends with the session
        selo.Nachipa01.push.JobAlert.dismiss(appContext)
        // Stop this phone receiving the previous user's pushes (delivery codes, orders, payouts).
        runCatching { kotlinx.coroutines.withTimeoutOrNull(10_000) { // logging out must also work without a signal
            val token = com.google.firebase.messaging.FirebaseMessaging.getInstance().token.await()
            functions.getHttpsCallable("user_unregisterFcmToken").call(mapOf("token" to token)).await()
        } }
        savedSession.clear(); screens.clear()
        auth.signOut(); session = null; selo.Nachipa01.domain.Fees.currency = "ZMW"; selo.Nachipa01.domain.Cities.useCountry(null, null)
    }

    private fun DocumentSnapshot.toListing() = Listing(
        id = id, sellerUid = getString("sellerUid") ?: "", sellerName = getString("sellerName") ?: "",
        title = getString("title") ?: "", description = getString("description") ?: "",
        priceNgwee = getLong("priceNgwee") ?: 0, category = getString("category") ?: "",
        zone = getString("zoneName") ?: "", thumbUrl = getString("thumbUrl"), videoUrl = getString("videoUrl"),
        stock = (getLong("stock") ?: 99).toInt(), stockTracked = getBoolean("stockTracked") ?: false, status = getString("status") ?: "live",
        sellerLat = getDouble("geo.lat")?.let { Math.round(it * 1000) / 1000.0 }, sellerLng = getDouble("geo.lng")?.let { Math.round(it * 1000) / 1000.0 },
        views = (getLong("viewCount") ?: 0).toInt(), saves = (getLong("saveCount") ?: 0).toInt(),
        aiEnhanced = getBoolean("aiEnhanced") == true, aiGeneratedMotion = getBoolean("aiGeneratedMotion") == true,
        originPlatform = getString("origin.partnerName"), checkoutUrl = getString("origin.checkoutUrl"),
        restaurant = get("restaurant.orgId") != null, menuOptions = selo.Nachipa01.domain.MenuOptions.parse(get("restaurant.modifierGroups")),
        variants = selo.Nachipa01.domain.Fashion.parseVariants(get("variants")), fashion = selo.Nachipa01.domain.Fashion.parseInfo(get("fashion")),
        variantMedia = selo.Nachipa01.domain.FashionPreview.parse(get("variantMedia")),
    )

    @Suppress("UNCHECKED_CAST")
    private fun DocumentSnapshot.toOrder() = Order(
        id = id, buyerUid = getString("buyerUid") ?: "", sellerUid = getString("sellerUid") ?: "", sourcePlatform = getString("sourcePlatform"),
        sellerName = getString("sellerName") ?: "", riderUid = getString("riderUid"), riderName = getString("riderName"),
        items = (get("items") as? List<Map<String, Any?>>)?.map {
            OrderItem(it["listingId"] as? String ?: "", it["title"] as? String ?: "",
                (it["qty"] as? Number)?.toInt() ?: 1, (it["unitNgwee"] as? Number)?.toLong() ?: 0,
                variantId = it["variantId"] as? String, variantLabel = it["variantLabel"] as? String)
        } ?: emptyList(),
        goodsNgwee = getLong("goodsNgwee") ?: 0, deliveryNgwee = getLong("deliveryNgwee") ?: 0,
        totalNgwee = getLong("totalNgwee") ?: 0, state = OrderState.from(getString("state")),
        zone = getString("zoneName") ?: "", dropoff = getString("dropoff") ?: "", pickup = getString("pickup") ?: "",
        deliveryCode = getString("deliveryCodeDisplay"), distanceKm = getDouble("distanceKm") ?: 0.0,
        isParcel = getBoolean("isParcel") ?: false, insuranceId = getString("insuranceId"),
        declaredValueNgwee = getLong("declaredValueNgwee") ?: 0, lipilaRef = getString("lipilaCollectionRef"),
        timeline = (get("timeline") as? Map<String, Any?>)?.mapValues { (_, v) -> selo.Nachipa01.domain.TimelineTime.ofAny((v as? com.google.firebase.Timestamp)?.toDate() ?: v) } ?: emptyMap(),
        paymentStatus = getString("paymentStatus") ?: "PENDING", paymentFailure = getString("paymentFailure"), walletMsisdn = getString("walletMsisdn"),
        serviceFeeNgwee = getLong("serviceFeeNgwee") ?: 0, processingFeeNgwee = getLong("processingFeeNgwee") ?: 0,
        pickupSmsFeeNgwee = getLong("pickupSmsFeeNgwee") ?: 0, smsCouponDiscountNgwee = getLong("smsCouponDiscountNgwee") ?: 0,
        buyerName = getString("buyerName") ?: "", buyerMsisdn = getString("buyerMsisdn") ?: "",
        itemsSummary = (get("items") as? List<Map<String, Any?>>)?.joinToString { "${it["qty"]} × ${it["title"]}" } ?: "",
        pickupLat = getDouble("pickupGeo.lat"), pickupLng = getDouble("pickupGeo.lng"), dropLat = getDouble("dropoffGeo.lat"), dropLng = getDouble("dropoffGeo.lng"),
        codeState = getString("codeSummary.state"), arrivedAt = getTimestamp("arrivedAt")?.toDate()?.time,
        unavailableDeadline = getTimestamp("unavailable.deadline")?.toDate()?.time, distanceApproximate = getBoolean("distanceApproximate") == true,
        riderLat = getDouble("riderGeo.lat"), riderLng = getDouble("riderGeo.lng"), trackingPolyline = getString("trackingPolyline"),
        etaMinutes = (getLong("navigation.estimatedMinutes") ?: getLong("etaMinutes"))?.toInt(),
        fulfilment = getString("fulfilment") ?: "delivery", kitchenStatus = getString("kitchen.status"), branchName = getString("branchName"),
        packedAt = getTimestamp("packedAt")?.toDate()?.time, sellerConfirmedAt = getTimestamp("sellerConfirmedAt")?.toDate()?.time,
        createdAtMs = getTimestamp("createdAt")?.toDate()?.time,
        payPlan = (get("payPlan") as? Map<String, Any?>)?.let { p ->
            fun n(k: String) = (p[k] as? Number)?.toLong()
            val pending = p["pending"] as? Map<*, *>
            selo.Nachipa01.data.model.PayPlan(n("totalMinor") ?: 0, n("receivedMinor") ?: 0, n("nextMinor") ?: 0, n("limitMinor"), n("minMinor") ?: 10_000, p["status"] as? String ?: "OPEN",
                (pending?.get("amountMinor") as? Number)?.toLong(), (pending?.get("atMs") as? Number)?.toLong() ?: 0, n("deadlineMs") ?: 0,
                (p["history"] as? List<Map<*, *>>).orEmpty().map { ((it["amountMinor"] as? Number)?.toLong() ?: 0) to ((it["atMs"] as? Number)?.toLong() ?: 0) })
        },
        handoverKind = getString("handover.kind"), handoverStarted = get("handover.startedAtMs") != null, handoverCodeState = getString("handover.code.state"),
        paidByBuyerCode = getString("releaseRule") == "BUYER_CODE",
    )

    override fun listings(category: String?): Flow<List<Listing>> {
        var q: Query = db.collection("listings").whereEqualTo("status", "live")
        if (category != null) q = q.whereEqualTo("category", category)
        return q.orderBy("publishedAt", Query.Direction.DESCENDING).limit(30).live()
            .map { s -> s.documents.map { it.toListing() } }.catch { emit(emptyList()) }
    }

    private fun uid() = auth.currentUser?.uid

    override fun buyerOrders(): Flow<List<Order>> = uid()?.let { u ->
        db.collection("orders").whereEqualTo("buyerUid", u).orderBy("createdAt", Query.Direction.DESCENDING).limit(50)
            .live().map { s -> s.documents.map { it.toOrder() } }.catch { emit(emptyList()) }
    } ?: flowOf(emptyList())

    override fun order(id: String): Flow<Order?> {
        val order = db.collection("orders").document(id).live().map { if (it.exists()) it.toOrder() else null }
        // The delivery code lives in a buyer-only document so riders can't read it from the order.
        val code = db.collection("deliveryCodes").document(id).live().map { it.getString("code") }.catch { emit(null) }
        return combine(order, kotlinx.coroutines.flow.merge(flowOf(null), code)) { o, c -> o?.copy(deliveryCode = c ?: o.deliveryCode) }
    }

    override suspend fun checkout(req: CheckoutRequest): String = call("order_create", mapOf(
        "sellerUid" to req.sellerUid, "dropoff" to req.dropoff, "walletMsisdn" to req.walletMsisdn,
        "items" to req.items.map { mapOf("listingId" to it.listingId, "qty" to it.qty, "mods" to it.mods, "variantId" to it.variantId) },
        "fulfilment" to req.fulfilment, "instructions" to req.instructions,
        "dropoffGeo" to req.dropoffPlace?.let { mapOf("lat" to it.lat, "lng" to it.lng) }, "addressId" to req.dropoffPlace?.addressId, "dropoffLandmark" to req.dropoffPlace?.landmark,
        "pickupSms" to req.pickupSms, "smsCouponCode" to req.smsCouponCode, "shareId" to req.shareId, "useGrowthCredits" to req.useGrowthCredits,
        "vehicleCategory" to req.vehicleCategory, "expectedDeliveryNgwee" to req.expectedDeliveryNgwee, "promoCode" to req.promoCode,
        "partPay" to true, // this app can pay in parts; without it the server refuses orders above the limit
    ))["orderId"] as String
    override suspend fun orderAction(action: String, orderId: String, data: Map<String, Any?>): Map<*, *> = call("order_api", data + mapOf("action" to action, "orderId" to orderId))

    /** Growth Network callables (growth_*): the screens read the maps directly; the server does every calculation. */
    override suspend fun growth(name: String, data: Map<String, Any?>): Map<*, *> = call(name, data)
    override suspend fun agency(name: String, data: Map<String, Any?>): Map<*, *> {
        require(name.startsWith("agency_")) { "not an agency call" }
        return call(name, data)
    }
    override suspend fun motion(name: String, data: Map<String, Any?>): Map<*, *> = call(name, data)
    // Car hire, services and EV calls go through one deployed function (auto_api) on the server.
    override suspend fun auto(name: String, data: Map<String, Any?>): Map<*, *> =
        if (AUTO_ROUTED.matches(name)) call("auto_api", mapOf("fn" to name, "data" to data)) else call(name, data)
    override suspend fun ads(name: String, data: Map<String, Any?>): Map<*, *> = call("ads_api", mapOf("fn" to name, "data" to data))
    override suspend fun property(name: String, data: Map<String, Any?>): Map<*, *> = call(name, data)
    override suspend fun market(name: String, data: Map<String, Any?>): Map<*, *> = call(name, data)
    override suspend fun uploadPrivate(folder: String, uri: Uri): String {
        val u = uid() ?: throw BackendException("Please log in again.")
        val root = if (folder == "incidents") "incidents" else "kyc"
        val ref = storage.reference.child("$root/$u/auto-${UUID.randomUUID()}.jpg")
        ref.putPhoto(uri)
        return ref.path.trimStart('/')
    }
    override suspend fun signupCountries(): List<selo.Nachipa01.domain.DialCountry> =
        ((call("public_signupCountries", emptyMap())["countries"] as? List<*>) ?: emptyList<Any>()).mapNotNull { r ->
            val m = r as? Map<*, *> ?: return@mapNotNull null
            val cc = (m["callingCode"] as? String)?.filter(Char::isDigit).orEmpty()
            val lengths = (m["nationalLengths"] as? List<*>)?.mapNotNull { (it as? Number)?.toInt() }.orEmpty()
            if (cc.isEmpty() || lengths.isEmpty()) null
            else selo.Nachipa01.domain.DialCountry(m["code"] as? String ?: return@mapNotNull null, m["name"] as? String ?: "", cc, lengths, m["example"] as? String ?: "")
        }.ifEmpty { listOf(selo.Nachipa01.domain.Dialing.ZAMBIA) }


    override suspend fun createShareLink(listingId: String, channel: String): Pair<String, String> {
        val r = call("listing_shareLink", mapOf("listingId" to listingId, "channel" to channel))
        return (r["url"] as String) to (r["text"] as String)
    }

    override suspend fun confirmReceipt(orderId: String) { call("order_confirmDelivery", mapOf("orderId" to orderId)) }

    override fun sellerStats(): Flow<SellerStats> = uid()?.let { u ->
        db.collection("sellerStats").document(u).live().map {
            SellerStats(it.getLong("earningsNgwee") ?: 0, it.getLong("todayNgwee") ?: 0, (it.getLong("toPack") ?: 0).toInt(),
                (it.getLong("liveListings") ?: 0).toInt(), (it.getLong("lowStock") ?: 0).toInt(),
                it.getLong("monthNgwee") ?: 0, (it.getLong("monthOrders") ?: 0).toInt())
        }.catch { emit(DemoData.sellerStats) }
    } ?: emptyFlow()

    override fun sellerOrders(): Flow<List<Order>> = uid()?.let { u ->
        db.collection("orders").whereEqualTo("sellerUid", u).whereIn("state", listOf("INITIATED", "ESCROW_LOCKED", "BROADCASTING", "RIDER_ASSIGNED"))
            // Unpaid orders stay hidden; part-paid ones are shown as "not yet released".
            .live().map { s -> s.documents.map { it.toOrder() }.filter { it.state != OrderState.INITIATED || it.partPaid } }.catch { emit(emptyList()) }
    } ?: flowOf(emptyList())

    override suspend fun confirmPack(orderId: String): ConfirmPackResult {
        val r = call("order_confirmPack", mapOf("orderId" to orderId))
        return ConfirmPackResult(ok = r["ok"] as? Boolean ?: true, state = (r["state"] as? String)?.let { OrderState.from(it) },
            confirmed = r["confirmed"] as? Boolean ?: (r["ok"] as? Boolean ?: true), ridersNotified = (r["ridersNotified"] as? Number)?.toInt(), message = r["message"] as? String)
    }

    private val appContext = app.applicationContext

    /** Uploads a photo resized to high quality (≤2560 px, JPEG 90, upright) — same look, a fraction of the size. */
    private suspend fun com.google.firebase.storage.StorageReference.putPhoto(uri: Uri) = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
        val f = MediaPrep.photoForUpload(appContext, uri)
        try { putFile(f?.let { Uri.fromFile(it) } ?: uri, JPEG).await() } finally { f?.delete() }
    }

    /**
     * Uploads listing media: photos are resized first (MediaPrep), every file carries its content type (the Storage
     * rules accept only images and videos), files go up in parallel, each is retried twice, and a failure says why
     * (and is sent to the activity log with the Storage error code, HTTP status and cause).
     */
    override suspend fun uploadMedia(uris: List<Uri>, onProgress: (Float) -> Unit): List<String> = kotlinx.coroutines.coroutineScope {
        val u = uid() ?: throw BackendException("Please log in again.")
        val batch = UUID.randomUUID().toString()
        val sent = LongArray(uris.size); val total = LongArray(uris.size)
        fun report() { val t = total.sum(); if (t > 0) onProgress((sent.sum().toFloat() / t).coerceIn(0f, 0.99f)) }
        val jobs = uris.mapIndexed { i, uri ->
            async(kotlinx.coroutines.Dispatchers.IO) {
                val video = MediaPrep.isVideo(appContext, uri)
                // Smaller files, same visible quality: photos ≤2560 px JPEG 90; videos 1080p 8 Mbps when larger.
                val file = if (video) MediaPrep.compressVideo(appContext, uri) else MediaPrep.photoForUpload(appContext, uri)
                val src = file?.let { Uri.fromFile(it) } ?: uri
                val meta = com.google.firebase.storage.StorageMetadata.Builder().setContentType(if (video) "video/mp4" else "image/jpeg").build()
                val ref = storage.reference.child("listing-uploads/$u/$batch/$i.${if (video) "mp4" else "jpg"}")
                var last: Exception? = null
                for (attempt in 0..2) {
                    try {
                        ref.putFile(src, meta).addOnProgressListener { t -> total[i] = t.totalByteCount; sent[i] = t.bytesTransferred; report() }.await()
                        file?.delete()
                        return@async ref.path
                    } catch (e: Exception) {
                        last = e
                        val se = e as? com.google.firebase.storage.StorageException
                        selo.Nachipa01.data.log.ActivityLog.error("upload_failed", "attempt ${attempt + 1} · ${if (video) "video" else "photo"} · code ${se?.errorCode} · http ${se?.httpResultCode} · ${e.message} · cause ${e.cause?.javaClass?.simpleName}: ${e.cause?.message}")
                        // Not worth retrying: no permission, signed out, file unreadable.
                        if (se?.errorCode == com.google.firebase.storage.StorageException.ERROR_NOT_AUTHORIZED || se?.errorCode == com.google.firebase.storage.StorageException.ERROR_NOT_AUTHENTICATED || ((se?.httpResultCode ?: 0) == 0 && (e.cause is java.io.FileNotFoundException || e.cause is SecurityException))) break
                        kotlinx.coroutines.delay(1_500L * (attempt + 1))
                    }
                }
                file?.delete()
                throw BackendException(uploadProblem(last, video))
            }
        }
        jobs.awaitAll().also { onProgress(1f) }
    }

    private fun uploadProblem(e: Exception?, video: Boolean): String {
        val se = e as? com.google.firebase.storage.StorageException
        val what = if (video) "video" else "photo"
        return when {
            (se?.httpResultCode ?: 0) == 0 && (e?.cause is java.io.FileNotFoundException || e?.cause is SecurityException) -> "The $what can't be read any more. Choose it again and retry."
            se?.errorCode == com.google.firebase.storage.StorageException.ERROR_NOT_AUTHENTICATED -> "Your session has expired. Log in again and retry."
            se?.errorCode == com.google.firebase.storage.StorageException.ERROR_NOT_AUTHORIZED -> "This $what was refused (only photos and videos under 100 MB). Try another one."
            se?.errorCode == com.google.firebase.storage.StorageException.ERROR_RETRY_LIMIT_EXCEEDED || e?.cause is java.io.IOException -> "The connection dropped while uploading. Check your data or Wi-Fi and try again."
            else -> "Upload failed (${se?.httpResultCode?.takeIf { it > 0 }?.let { "HTTP $it" } ?: "code ${se?.errorCode ?: "?"}"}). Try again; if it keeps happening, contact support."
        }
    }

    override suspend fun runAiPipeline(mediaPaths: List<String>, prompt: String?, onStep: (Int) -> Unit, labels: List<Pair<String, Float>>, mediaType: String): AiDraft {
        onStep(3)
        val res = call("listing_runAiPipeline", mapOf("framePaths" to mediaPaths, "prompt" to prompt, "mediaType" to mediaType,
            "onDeviceLabels" to labels.map { mapOf("text" to it.first, "confidence" to it.second.toDouble()) }))
        onStep(5)
        @Suppress("UNCHECKED_CAST")
        return AiDraft(
            title = res["title"] as? String ?: "", description = res["description"] as? String ?: "",
            priceNgwee = (res["priceNgwee"] as? Number)?.toLong() ?: 0,
            priceLowNgwee = (res["priceLowNgwee"] as? Number)?.toLong() ?: 0,
            priceHighNgwee = (res["priceHighNgwee"] as? Number)?.toLong() ?: 0,
            category = res["category"] as? String ?: "", tags = res["tags"] as? List<String> ?: emptyList(),
            mediaPaths = mediaPaths, comparables = (res["comparables"] as? Number)?.toInt() ?: 0,
            condition = res["condition"] as? String ?: "Good", priceScope = res["priceScope"] as? String ?: "",
        )
    }

    override suspend fun publishListing(draft: AiDraft, asDraft: Boolean): String = call("listing_publish", mapOf(
        "title" to draft.title, "description" to draft.description, "priceNgwee" to draft.priceNgwee,
        "category" to draft.category, "tags" to draft.tags, "mediaPaths" to draft.mediaPaths,
        "stock" to draft.stock, "asDraft" to asDraft,
    ))["listingId"] as String

    override fun riderStats(): Flow<RiderStats> = uid()?.let { u ->
        combine(db.collection("riderWallets").document(u).live(), riderHistory()) { it, h ->
            val dayStart = java.util.Calendar.getInstance().apply { set(java.util.Calendar.HOUR_OF_DAY, 0); set(java.util.Calendar.MINUTE, 0); set(java.util.Calendar.SECOND, 0) }.timeInMillis
            val today = h.filter { d -> d.at >= dayStart }; val week = h.filter { d -> d.at >= System.currentTimeMillis() - 7 * 86_400_000L }
            val weekFund = (6 downTo 0).map { d -> h.filter { x -> x.at in (dayStart - d * 86_400_000L) until (dayStart - d * 86_400_000L + 86_400_000L) }.sumOf { x -> x.fundNgwee } }
            RiderStats(today.sumOf { d -> d.netNgwee }, today.size,
                (it.getLong("activeCount") ?: 0).toInt(), (it.getLong("acceptanceRate") ?: 100).toInt(),
                it.getLong("socialFundNgwee") ?: 0, (it.getLong("completedDeliveries") ?: 0).toInt(),
                it.getLong("availableNgwee") ?: 0, it.getString("tier") ?: "Starter", weekFund,
                weekNetNgwee = week.sumOf { d -> d.netNgwee }, todayKm = today.sumOf { d -> d.km }, fundTodayNgwee = today.sumOf { d -> d.fundNgwee },
                bonusWeekNgwee = week.sumOf { d -> d.bonusNgwee })
        }.catch { emit(DemoData.riderStats) }
    } ?: emptyFlow()

    override fun availableJobs(): Flow<List<Order>> = combine(
        // Pull first: the server adds this rider to every unassigned packed order in their area (orders placed while they
        // were offline), then the live query lists them. Accepted orders leave BROADCASTING and drop out of the list.
        db.collection("orders").whereEqualTo("state", "BROADCASTING").whereArrayContains("notifiedRiders", uid() ?: "-").limit(30).live()
            .onStart { runCatching { call("rider_openOrders", emptyMap()) } }
            .map { s -> s.documents.map { it.toOrder() }.filter { it.riderUid == null } }.catch { emit(emptyList()) },
        db.collection("parcels").whereEqualTo("status", "AWAITING_RIDER").whereArrayContains("notifiedRiders", uid() ?: "-").limit(10).live()
            .map { s -> s.documents.map { it.parcelAsJob() } }.catch { emit(emptyList()) }) { a, b -> a + b }

    /** Parcels ride the same rider screens as marketplace orders (kind = "parcel"). Riders only ever see their earnings. */
    @Suppress("UNCHECKED_CAST")
    private fun DocumentSnapshot.parcelAsJob(): Order {
        val p = toParcel(uid())
        val st = when (p.status) { ParcelStatus.AWAITING_RIDER -> OrderState.BROADCASTING; ParcelStatus.RIDER_ASSIGNED -> OrderState.RIDER_ASSIGNED; ParcelStatus.AWAITING_PAYMENT -> OrderState.PICKED_UP
            ParcelStatus.IN_TRANSIT -> OrderState.IN_TRANSIT; ParcelStatus.AWAITING_DELIVERY_CODE -> OrderState.AWAITING_DELIVERY_CODE
            ParcelStatus.DELIVERED, ParcelStatus.COMPLETED -> OrderState.DELIVERED; else -> OrderState.CANCELLED }
        val earn = ((get("fees") as? Map<String, Any?>)?.get("riderEarningsNgwee") as? Number)?.toLong()
        return Order(id, getString("senderUid") ?: "", getString("senderUid") ?: "", p.senderName.ifBlank { "Sender" }, getString("riderUid"), p.riderName,
            listOf(OrderItem("", p.description.ifBlank { p.category }, 1, 0)), 0, p.deliveryNgwee, p.totalNgwee, st, getString("cityName") ?: "",
            p.dropoff.directions ?: p.dropoff.address.ifBlank { p.dropoff.label }, p.pickup.directions ?: p.pickup.address.ifBlank { p.pickup.label }, distanceKm = p.distanceKm, isParcel = true,
            buyerName = p.receiverName, buyerMsisdn = p.receiverMsisdn, itemsSummary = "${p.description} · ${p.weightBand}",
            pickupLat = p.pickup.lat, pickupLng = p.pickup.lng, dropLat = p.dropoff.lat, dropLng = p.dropoff.lng, kind = "parcel", codeState = p.codeState,
            arrivedAt = getTimestamp("arrivedAt")?.toDate()?.time, riderEarningsNgwee = earn, weightBand = p.weightBand, distanceApproximate = p.approximate,
            sourcePlatform = (get("source") as? Map<String, Any?>)?.get("platform") as? String, deliveryInstructions = p.deliveryInstructions,
            priority = getString("priority") ?: "STANDARD", awaitingSenderPayment = p.status == ParcelStatus.AWAITING_PAYMENT)
    }

    override fun riderOnline(): Flow<Boolean?> = uid()?.let { u ->
        db.collection("riderPresence").document(u).live().map<com.google.firebase.firestore.DocumentSnapshot, Boolean?> { it.getBoolean("isOnline") ?: false }.catch { emit(null) }
    } ?: flowOf(null)

    override suspend fun setOnline(online: Boolean) {
        val u = uid() ?: return
        val ref = rtdb.getReference("presence/$u")
        // Online stays on until the rider taps Go offline: closing the app or losing signal doesn't change it.
        ref.onDisconnect().cancel()
        // The server decides first (it needs a zone and a connection): a switch that failed must not take effect later.
        call("rider_setPresence", mapOf("online" to online))
        ref.updateChildren(mapOf("isOnline" to online, "lastSeen" to ServerValue.TIMESTAMP)).kept()
    }

    override suspend fun acceptJob(orderId: String) {
        if (orderId.startsWith("PCL-")) call("rider_acceptParcel", mapOf("parcelId" to orderId)) else call("rider_acceptOrder", mapOf("orderId" to orderId))
    }

    override fun riderActiveJobs(): Flow<List<Order>> = uid()?.let { u ->
        combine(db.collection("orders").whereEqualTo("riderUid", u).whereIn("state", listOf("RIDER_ASSIGNED", "PICKED_UP", "IN_TRANSIT", "AWAITING_DELIVERY_CODE"))
            .live().map { s -> s.documents.map { it.toOrder() } }.catch { emit(emptyList()) },
            db.collection("parcels").whereEqualTo("riderUid", u).whereIn("status", listOf("RIDER_ASSIGNED", "AWAITING_PAYMENT", "IN_TRANSIT", "AWAITING_DELIVERY_CODE"))
            .live().map { s -> s.documents.map { it.parcelAsJob() } }.catch { emit(emptyList()) }) { a, b -> a + b }
    } ?: flowOf(emptyList())

    override suspend fun markCollected(orderId: String) { call("rider_markCollected", mapOf("orderId" to orderId)) }


    /* ======================================================= v6.1 discovery */

    @Suppress("UNCHECKED_CAST")
    private fun Map<*, *>.toListing(): Listing {
        val st = this["stats"] as? Map<String, Any?> ?: emptyMap()
        fun n(k: String) = (this[k] as? Number)
        return Listing(
            variants = selo.Nachipa01.domain.Fashion.parseVariants(this["variants"]), fashion = selo.Nachipa01.domain.Fashion.parseInfo(this["fashion"]),
            variantMedia = selo.Nachipa01.domain.FashionPreview.parse(this["variantMedia"]),
            id = this["id"] as String, sellerUid = this["sellerUid"] as? String ?: "", sellerName = this["sellerName"] as? String ?: "",
            title = this["title"] as? String ?: "", description = this["description"] as? String ?: "", priceNgwee = n("priceNgwee")?.toLong() ?: 0,
            category = this["category"] as? String ?: "", zone = this["district"] as? String ?: "", thumbUrl = this["thumbUrl"] as? String,
            videoUrl = this["videoUrl"] as? String, mediaType = this["mediaType"] as? String ?: "photo",
            photoUrls = (this["photoUrls"] as? List<String>) ?: emptyList(), sellerVerified = this["sellerVerified"] == true,
            postedByAgent = this["postedBy"] == "AGENT" || this["agent"] is Map<*, *>,
            agentName = ((this["agent"] as? Map<*, *>)?.get("name") as? String) ?: "", agentVerified = (this["agent"] as? Map<*, *>)?.get("verified") == true,
            condition = this["condition"] as? String ?: "", availability = this["availability"] as? String ?: "In Stock",
            // Without these every feed/search/shop product looked sold out (Buy and Add to Cart hidden).
            stock = n("stock")?.toInt() ?: 99, stockTracked = this["stockTracked"] == true, status = this["status"] as? String ?: "live",
            province = this["province"] as? String ?: "", district = this["district"] as? String ?: "", locationLabel = this["locationLabel"] as? String ?: "", tags = (this["tags"] as? List<String>) ?: emptyList(),
            sellerLat = ((this["sellerGeo"] ?: this["geo"]) as? Map<*, *>)?.get("lat")?.let { (it as? Number)?.toDouble() },
            sellerLng = ((this["sellerGeo"] ?: this["geo"]) as? Map<*, *>)?.get("lng")?.let { (it as? Number)?.toDouble() },
            likes = (st["likes"] as? Number)?.toInt() ?: 0, shares = (st["shares"] as? Number)?.toInt() ?: 0, views = (st["views"] as? Number)?.toInt() ?: 0,
            discountPct = n("discountPct")?.toDouble() ?: 0.0, discountNgwee = n("discountNgwee")?.toLong() ?: 0,
            rankSource = this["rankSource"] as? String, publishedAt = n("publishedAt")?.toLong() ?: 0, promoId = this["promoId"] as? String,
            aiEnhanced = this["aiEnhanced"] == true, aiGeneratedMotion = this["aiGeneratedMotion"] == true,
            promoLabel = (this["promo"] as? Map<*, *>)?.get("label") as? String, promoType = (this["promo"] as? Map<*, *>)?.get("type") as? String,
            promoEndsAt = ((this["promo"] as? Map<*, *>)?.get("endsAt") as? Number)?.toLong(),
            originPlatform = (this["origin"] as? Map<*, *>)?.get("platform") as? String, checkoutUrl = (this["origin"] as? Map<*, *>)?.get("checkoutUrl") as? String,
            restaurant = (this["restaurant"] as? Map<*, *>)?.get("orgId") != null,
            menuOptions = selo.Nachipa01.domain.MenuOptions.parse((this["restaurant"] as? Map<*, *>)?.get("modifierGroups")),
        )
    }
    /** Runs [live]; with no connection it falls back to products already on the phone (OfflineCatalog). */
    private suspend fun <T> orOffline(live: suspend () -> T, cached: () -> T): T = try {
        live().also { OfflineCatalog.offline.value = false }
    } catch (e: BackendException) {
        if (e.message != NETWORK_ERROR || OfflineCatalog.count() == 0) throw e
        OfflineCatalog.offline.value = true; cached()
    }
    private fun cachedListings(records: List<Map<String, Any?>>) = records.mapNotNull { runCatching { it.toListing() }.getOrNull() }
    @Suppress("UNCHECKED_CAST")
    private fun Map<*, *>.listings(key: String) = (this[key] as? List<Map<*, *>>)?.also { OfflineCatalog.remember(it) }?.map { it.toListing() } ?: emptyList()

    override suspend fun logEvents(events: List<BehaviourEvent>, variant: String?) {
        val u = uid() ?: return
        val batch = db.batch()
        events.forEach { batch.set(db.collection("behaviourEvents").document(Keys.eventKey(u)), it.toMap(u, variant)) }
        batch.commit().kept()
    }

    override suspend fun feed(sessionId: String?, count: Int): FeedPage = orOffline({ liveFeed(sessionId, count) }) {
        // Offline: page through the products already seen, newest first.
        val from = sessionId?.removePrefix("offline:")?.toIntOrNull() ?: 0
        FeedPage("offline:${from + count}", cachedListings(OfflineCatalog.all().drop(from).take(count)), "offline")
    }
    private suspend fun liveFeed(sessionId: String?, count: Int): FeedPage {
        val r = call("feed_next", mapOf("sessionId" to sessionId?.takeUnless { it.startsWith("offline:") }, "count" to count))
        @Suppress("UNCHECKED_CAST") val g = r["guard"] as? Map<String, Any?> ?: emptyMap()
        fun gi(k: String, d: Int) = (g[k] as? Number)?.toInt() ?: d
        return FeedPage(r["sessionId"] as String, r.listings("items"), r["variant"] as? String ?: "control", (r["cohort"] as? Number)?.toInt() ?: 0,
            FeedGuard(gi("minutesToday", 0), g["warn"] == true, g["capReached"] == true, g["budgetCheck"] == true, gi("warnAtMinutes", 130), gi("capMinutes", 145)))
    }

    @Suppress("UNCHECKED_CAST")
    private fun rails(r: Map<*, *>) = (r["rails"] as? List<Map<*, *>>)?.map { Rail(it["id"] as String, it["title"] as String, it.listings("items")) } ?: emptyList()
    /** A main-screen call whose answer is kept for the next start (ScreenCache). */
    private suspend fun remembered(name: String): Map<*, *> = call(name, emptyMap()).also { r -> uid()?.let { u -> bg.launch { screens.save(u, name, r) } } }
    private suspend fun <T> lastAnswer(name: String, read: (Map<*, *>) -> T): T? = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
        uid()?.let { screens.load(it, name) }?.let { runCatching { read(it) }.getOrNull() } }
    override suspend fun savedHomeRails(): List<Rail>? = lastAnswer("home_rails", ::rails)
    override suspend fun savedStories(): List<Story>? = lastAnswer("stories_list", ::storiesOf)
    override suspend fun savedSellerDashboard(): SellerDashboard? = lastAnswer("seller_dashboard", ::dashboardOf)
    override suspend fun savedFeed(count: Int): List<Listing> = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
        OfflineCatalog.ready(); cachedListings(OfflineCatalog.all().filter { (it["status"] ?: "live") == "live" && it["sellerUid"] != uid() }.take(count)) }
    override suspend fun savedListing(id: String): Listing? = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
        OfflineCatalog.ready(); OfflineCatalog.get(id)?.let { r -> runCatching { r.toListing() }.getOrNull() } }
    @Suppress("UNCHECKED_CAST")
    override suspend fun homeRails(): List<Rail> = orOffline({ rails(remembered("home_rails")) }) {
        listOf(Rail("offline", "Saved on your phone", cachedListings(OfflineCatalog.all().take(20)))) }

    @Suppress("UNCHECKED_CAST")
    override suspend fun search(query: String, filters: SearchFilters): SearchResult = orOffline({ liveSearch(query, filters) }) {
        SearchResult(cachedListings(OfflineCatalog.search(query)), emptyList()) }
    @Suppress("UNCHECKED_CAST")
    private suspend fun liveSearch(query: String, filters: SearchFilters): SearchResult {
        val r = call("search_listings", mapOf("q" to query, "filters" to mapOf("minNgwee" to filters.minNgwee, "maxNgwee" to filters.maxNgwee,
            "province" to filters.province, "district" to filters.district, "condition" to filters.condition, "mediaType" to filters.mediaType,
            "availability" to filters.availability, "category" to filters.category, "verifiedOnly" to filters.verifiedOnly)))
        return SearchResult(r.listings("results"), (r["alsoSearched"] as? List<String>) ?: emptyList())
    }

    override suspend fun listing(id: String): Listing? = try {
        val d = db.collection("listings").document(id).get().await()
        if (!d.exists()) null
        else (d.data!!.filterValues { it !is com.google.firebase.Timestamp } + ("id" to d.id) + ("publishedAt" to (d.getTimestamp("publishedAt")?.toDate()?.time ?: 0L)))
            .also { OfflineCatalog.remember(listOf(it)) }.toListing()
    } catch (e: Exception) {
        OfflineCatalog.get(id)?.let { OfflineCatalog.offline.value = true; it.toListing() } ?: throw (e as? BackendException ?: BackendException(NETWORK_ERROR))
    }

    override fun likedIds(): Flow<Set<String>> = uid()?.let { u ->
        db.collection("likes").document(u).collection("items").live().map { s -> s.documents.map { it.id }.toSet() }.catch { emit(emptySet()) }
    } ?: flowOf(emptySet())

    override fun likedListings(): Flow<List<Listing>> = likedIds().map { ids -> ids.take(30).mapNotNull { runCatching { listing(it) }.getOrNull() } }

    @Suppress("UNCHECKED_CAST")
    override fun wishlists(): Flow<List<Wishlist>> = uid()?.let { u ->
        db.collection("wishlists").document(u).collection("lists").live()
            .map { s -> s.documents.map { Wishlist(it.id, it.getString("name") ?: "", (it.get("itemIds") as? List<String>) ?: emptyList()) } }
            .catch { emit(emptyList()) }
    } ?: flowOf(emptyList())

    override suspend fun createWishlist(name: String) {
        val u = uid() ?: return
        db.collection("wishlists").document(u).collection("lists").document(name.lowercase().replace(Regex("[^a-z0-9]+"), "-").take(40))
            .set(mapOf("name" to name.take(40), "itemIds" to emptyList<String>()), SetOptions.merge()).kept()
    }

    override suspend fun saveToWishlist(listingId: String, wishlistName: String) {
        val u = uid() ?: return
        val id = wishlistName.lowercase().replace(Regex("[^a-z0-9]+"), "-").take(40)
        db.collection("wishlists").document(u).collection("lists").document(id)
            .set(mapOf("name" to wishlistName.take(40), "itemIds" to FieldValue.arrayUnion(listingId)), SetOptions.merge()).kept()
    }

    override fun following(): Flow<Set<String>> = uid()?.let { u ->
        db.collection("follows").whereEqualTo("followerUid", u).live().map { s -> s.documents.mapNotNull { it.getString("sellerUid") }.toSet() }.catch { emit(emptySet()) }
    } ?: flowOf(emptySet())

    override suspend fun setFollow(sellerUid: String, follow: Boolean) {
        val u = uid() ?: return
        val ref = db.collection("follows").document("${u}_$sellerUid")
        if (follow) ref.set(mapOf("followerUid" to u, "sellerUid" to sellerUid, "at" to FieldValue.serverTimestamp())).kept() else ref.delete().kept()
    }

    override suspend fun shareToUser(listingId: String, phone: String) { call("share_toUser", mapOf("listingId" to listingId, "phone" to phone)) }

    override suspend fun setLeadConsent(consent: Boolean, ageBand: String?) {
        val u = uid() ?: return
        db.collection("users").document(u).update(mapOf("leadConsent" to consent, "leadConsentAt" to FieldValue.serverTimestamp(), "ageBand" to ageBand)).kept()
    }

    @Suppress("UNCHECKED_CAST")
    override suspend fun sellerDashboard(): SellerDashboard = dashboardOf(remembered("seller_dashboard"))
    @Suppress("UNCHECKED_CAST")
    private fun dashboardOf(r: Map<*, *>): SellerDashboard {
        fun card(m: Map<*, *>?) = m?.let { SellerListingCard(it["id"] as String, it["title"] as? String ?: "", it["status"] as? String ?: "", it["thumbUrl"] as? String,
            it["mediaType"] as? String ?: "photo", (it["priceNgwee"] as? Number)?.toLong() ?: 0, (it["views"] as? Number)?.toInt() ?: 0,
            (it["likes"] as? Number)?.toInt() ?: 0, (it["shares"] as? Number)?.toInt() ?: 0, (it["enquiries"] as? Number)?.toInt() ?: 0,
            (it["postedAt"] as? Number)?.toLong() ?: 0, it["studioStatus"] as? String, it["studioApplied"] == true, it["studioVideoUrl"] as? String, it["studioError"] as? String,
            it["hasVariants"] == true, (it["colourPreviews"] as? Number)?.toInt() ?: 0) }
        val w = r["week"] as Map<String, Number>; val f = r["funnel"] as Map<String, Number>; val t = r["top"] as Map<String, Map<*, *>?>
        val a = r["audience"] as Map<String, Map<String, Number>>
        return SellerDashboard((r["listings"] as List<Map<*, *>>).mapNotNull { card(it) }, w["views"]!!.toInt(), w["lastWeekViews"]!!.toInt(),
            w["likes"]!!.toInt(), w["shares"]!!.toInt(), w["enquiries"]!!.toInt(),
            listOf("Views" to f["views"]!!.toInt(), "Taps" to f["taps"]!!.toInt(), "Enquiries" to f["enquiries"]!!.toInt(), "Sales" to f["sales"]!!.toInt()),
            mapOf("views" to card(t["views"]), "enquiries" to card(t["enquiries"]), "likes" to card(t["likes"])),
            a["ageBand"]!!.mapValues { it.value.toInt() }, a["province"]!!.mapValues { it.value.toInt() },
            a["peakHours"]!!.mapKeys { it.key.toInt() }.mapValues { it.value.toInt() })
    }

    override suspend fun bulkListings(action: String, ids: List<String>?): Int =
        (call("seller_bulkListings", mapOf("action" to action, "ids" to ids))["updated"] as? Number)?.toInt() ?: 0

    override suspend fun fashionBrowse(filters: selo.Nachipa01.domain.FashionFilters, offset: Int): selo.Nachipa01.domain.FashionPage {
        val r = call("fashion_browse", filters.toMap() + ("offset" to offset))
        val items = (r["items"] as? List<*>).orEmpty().mapNotNull { it as? Map<*, *> }
        val fc = r["facets"] as? Map<*, *> ?: emptyMap<String, Any>()
        fun facet(k: String) = (fc[k] as? List<*>).orEmpty().mapNotNull { (it as? Map<*, *>)?.let { m -> selo.Nachipa01.domain.FashionFacet(m["value"] as? String ?: return@mapNotNull null, (m["n"] as? Number)?.toInt() ?: 0) } }
        val prices = fc["prices"] as? Map<*, *>
        return selo.Nachipa01.domain.FashionPage(items.map { it.toListing() }, items.associate { (it["id"] as String) to ((it["fromNgwee"] as? Number)?.toLong() ?: 0L) },
            (r["total"] as? Number)?.toInt() ?: 0, (r["nextOffset"] as? Number)?.toInt(), facet("sizes"), facet("colours"), facet("productTypes"), facet("brands"), facet("materials"),
            (prices?.get("min") as? Number)?.toLong(), (prices?.get("max") as? Number)?.toLong())
    }
    override suspend fun fashionAnalyze(listingId: String, photos: List<String>, audience: String?, productType: String?, instruction: String?): selo.Nachipa01.domain.FashionDraft {
        val r = call("fashion_analyze", mapOf("listingId" to listingId, "photos" to photos, "audience" to audience, "productType" to productType, "instruction" to instruction))
        return selo.Nachipa01.domain.FashionStudio.parseDraft(r["draft"] as? Map<*, *> ?: emptyMap<String, Any>())
    }
    override suspend fun fashionEnhance(listingId: String, photo: String): List<selo.Nachipa01.domain.EnhancedPhoto> =
        (call("fashion_enhance", mapOf("listingId" to listingId, "photo" to photo))["variants"] as? List<*>).orEmpty().mapNotNull { v ->
            (v as? Map<*, *>)?.let { selo.Nachipa01.domain.EnhancedPhoto(it["id"] as? String ?: "", it["label"] as? String ?: "", it["url"] as? String ?: return@mapNotNull null) } }
    override suspend fun fashionApply(listingId: String, title: String, description: String, tags: List<String>, info: selo.Nachipa01.domain.FashionInfo,
                                      brandConfirmed: Boolean, materialConfirmed: Boolean, mainPhotoUrl: String?) {
        call("fashion_applyDetails", mapOf("listingId" to listingId, "title" to title, "description" to description, "tags" to tags,
            "fashion" to mapOf("audience" to info.audience, "department" to info.department, "productType" to info.productType, "brand" to info.brand, "material" to info.material),
            "brandConfirmed" to brandConfirmed, "materialConfirmed" to materialConfirmed, "mainPhotoUrl" to mainPhotoUrl))
    }
    override suspend fun fashionSizeSystems(): Pair<Boolean, List<selo.Nachipa01.domain.SizeSystem>> {
        val r = call("fashion_sizeSystems", emptyMap())
        return (r["enabled"] == true) to selo.Nachipa01.domain.Fashion.parseSystems(r["systems"])
    }
    override suspend fun fashionSettings() = selo.Nachipa01.domain.FashionSettings.parse(call("fashion_sizeSystems", emptyMap()))
    override suspend fun fashionCatalogue() = selo.Nachipa01.domain.Fashion.parseCatalogue(call("fashion_sizeSystems", emptyMap()))
    override suspend fun sellerCollections() = selo.Nachipa01.domain.FashionCollection.parse(call("seller_collections", emptyMap())["collections"])
    override suspend fun saveCollection(id: String?, name: String, listingIds: List<String>): selo.Nachipa01.domain.FashionCollection {
        val r = call("seller_collection_save", mapOf("id" to id, "name" to name, "listingIds" to listingIds))
        return selo.Nachipa01.domain.FashionCollection(r["id"] as String, r["name"] as? String ?: name, "", (r["listingIds"] as? List<*>).orEmpty().map { it.toString() })
    }
    override suspend fun deleteCollection(id: String) { call("seller_collection_delete", mapOf("id" to id)) }
    override suspend fun fashionCollections() = selo.Nachipa01.domain.FashionCollection.parse(call("fashion_collections", emptyMap())["collections"])
    override suspend fun saveListingVariants(listingId: String, variants: List<selo.Nachipa01.domain.ListingVariant>, fashion: selo.Nachipa01.domain.FashionInfo?): List<selo.Nachipa01.domain.ListingVariant> {
        val r = call("seller_listingVariants_save", mapOf("listingId" to listingId,
            "variants" to variants.map { mapOf("colour" to it.colour, "sizeSystem" to it.sizeSystem, "size" to it.size, "sku" to it.sku.ifBlank { null }, "priceNgwee" to it.priceNgwee, "stock" to it.stock) },
            "fashion" to fashion?.let { f -> mapOf("audience" to f.audience, "department" to f.department, "productType" to f.productType, "brand" to f.brand, "material" to f.material,
                "sizeChart" to f.sizeChart.map { mapOf("size" to it.size, "measurements" to it.measurements) }) }))
        return selo.Nachipa01.domain.Fashion.parseVariants(r["variants"])
    }

    override suspend fun updateListing(id: String, changes: Map<String, Any?>) { call("listing_update", mapOf("listingId" to id, "changes" to changes)) }

    override suspend fun saveSellerSettings(settings: Map<String, Any?>) {
        val u = uid() ?: return
        db.collection("users").document(u).update(settings.filterKeys { it in setOf("storeName", "photoUrl", "coverUrl", "province", "district", "area",
            "businessTags", "paymentPrefs", "notificationPrefs", "landmark") }).kept()
    }

    override suspend fun publishListingV2(req: PublishRequest): String = call("listing_publish", mapOf(
        "mediaType" to req.mediaType, "videoPath" to req.videoPath, "photoPaths" to req.photoPaths, "thumbPath" to req.thumbPath,
        "durationMs" to req.durationMs, "title" to req.title, "description" to req.description, "priceNgwee" to req.priceNgwee,
        "category" to req.category, "condition" to req.condition, "availability" to req.availability, "province" to req.province,
        "district" to req.district, "location" to req.location, "tags" to req.tags, "discountPct" to req.discountPct, "aiUsed" to req.aiUsed,
        "asDraft" to req.asDraft, "studioEdit" to req.studioEdit, "area" to req.area, "standNo" to req.standNo, "lat" to req.lat, "lng" to req.lng,
        "stock" to req.stock,
    ))["listingId"] as String

    /* ======================================================= v6.2 payments + promotions */

    override suspend fun retryPayment(orderId: String, walletMsisdn: String) {
        call("order_retryPayment", mapOf("orderId" to orderId, "walletMsisdn" to walletMsisdn))
    }

    private fun Targeting.toMap() = mapOf("ageBands" to ageBands, "provinces" to provinces, "districts" to districts, "interests" to interests,
        "searchIntent" to searchIntent, "followers" to followers)

    override suspend fun estimateAudience(t: Targeting, reach: BoostReach): Int =
        (call("promo_estimate", mapOf("targeting" to t.toMap(), "reach" to reach.name))["audience"] as? Number)?.toInt() ?: 0

    override suspend fun createPromotion(type: String, listingId: String, reach: BoostReach, days: Int, t: Targeting, walletMsisdn: String): String =
        call("promo_create", mapOf("type" to type, "listingId" to listingId, "reach" to reach.name, "days" to days, "targeting" to t.toMap(),
            "walletMsisdn" to walletMsisdn))["promoId"] as String

    override suspend fun retryPromotionPayment(promoId: String, walletMsisdn: String) {
        call("promo_retryPayment", mapOf("promoId" to promoId, "walletMsisdn" to walletMsisdn))
    }

    @Suppress("UNCHECKED_CAST")
    private fun DocumentSnapshot.toPromotion(): Promotion {
        val t = get("targeting") as? Map<String, Any?> ?: emptyMap()
        val st = get("stats") as? Map<String, Number> ?: emptyMap()
        return Promotion(id, getString("type") ?: "boost", getString("listingId") ?: "", getString("listingTitle") ?: "", getString("status") ?: "",
            getLong("priceNgwee") ?: 0, (getLong("days") ?: 1).toInt(), getString("reach") ?: "LOCAL",
            Targeting((t["ageBands"] as? List<String>) ?: emptyList(), (t["provinces"] as? List<String>) ?: emptyList(), (t["districts"] as? List<String>) ?: emptyList(),
                (t["interests"] as? List<String>) ?: emptyList(), t["searchIntent"] != false, t["followers"] != false),
            getTimestamp("startsAt")?.toDate()?.time ?: 0, getTimestamp("endsAt")?.toDate()?.time ?: 0,
            st["impressions"]?.toInt() ?: 0, st["clicks"]?.toInt() ?: 0, st["likes"]?.toInt() ?: 0, st["enquiries"]?.toInt() ?: 0,
            getString("failureReason"), getString("walletMsisdn"), (getLong("estimatedReach") ?: 0).toInt())
    }

    override fun promotion(id: String): Flow<Promotion?> =
        db.collection("promotions").document(id).live().map { if (it.exists()) it.toPromotion() else null }

    override fun myPromotions(): Flow<List<Promotion>> = uid()?.let { u ->
        db.collection("promotions").whereEqualTo("sellerUid", u).orderBy("createdAt", Query.Direction.DESCENDING).limit(50).live()
            .map { s -> s.documents.map { it.toPromotion() } }.catch { emit(emptyList()) }
    } ?: flowOf(emptyList())

    @Suppress("UNCHECKED_CAST")
    override suspend fun stories(): List<Story> = storiesOf(remembered("stories_list"))
    @Suppress("UNCHECKED_CAST")
    private fun storiesOf(r: Map<*, *>): List<Story> = (r["stories"] as? List<Map<*, *>>)?.map {
        Story(it["promoId"] as String, (it["listing"] as Map<*, *>).toListing(), it["sellerName"] as? String ?: "", it["followed"] == true)
    } ?: emptyList()

    // ---------------- v6.3 rider post-login
    override suspend fun declineJob(orderId: String) {
        if (orderId.startsWith("PCL-")) call("rider_declineParcel", mapOf("parcelId" to orderId)) else call("rider_declineOrder", mapOf("orderId" to orderId))
    }
    override suspend fun rateBuyer(orderId: String, stars: Int) { call("rider_rateBuyer", mapOf("orderId" to orderId, "stars" to stars)) }

    override fun riderProfile(): Flow<RiderProfile?> = uid()?.let { u ->
        combine(db.collection("users").document(u).live(), db.collection("riderWallets").document(u).live()) { p, w ->
            @Suppress("UNCHECKED_CAST") val ec = p.get("emergencyContact") as? Map<String, Any?> ?: emptyMap()
            @Suppress("UNCHECKED_CAST") val rs = p.get("riderSettings") as? Map<String, Any?> ?: emptyMap()
            val prof: RiderProfile? = RiderProfile(u, p.getString("fullName") ?: "", p.getString("msisdn") ?: "", p.getString("area") ?: "", p.getString("city") ?: "Lusaka",
                p.getString("vehicle") ?: "Motorbike", p.getString("vehicleDetails.plate") ?: "", p.getString("photoPath")?.let { mediaUrl(it) } ?: p.getString("photoUrl"), w.getString("tier") ?: "Starter",
                w.getDouble("rating") ?: 0.0, (w.getLong("ratingCount") ?: 0).toInt(), (w.getLong("completedDeliveries") ?: 0).toInt(),
                (w.getLong("completionRate") ?: 100).toInt(), (w.getLong("acceptanceRate") ?: 100).toInt(),
                ec["name"] as? String ?: "", ec["phone"] as? String ?: "", p.getString("payoutWallet") ?: "",
                p.getString("memberSince") ?: "",
                (rs["weeklyTargetNgwee"] as? Number)?.toLong() ?: 100_000, rs["autoSettle"] as? Boolean ?: true,
                offersPassenger = p.getBoolean("services.passenger"), offersParcels = p.getBoolean("services.parcels"), offersCargo = p.getBoolean("services.cargo"),
                passengerClass = p.getString("passengerClass"), kycVerified = p.getString("kycStatus") == "VERIFIED")
            prof
        }.catch { emit(null) }
    } ?: flowOf(null)

    override suspend fun updateRiderProfile(changes: Map<String, Any?>, photo: Uri?) {
        val u = uid() ?: throw BackendException("Please log in again.")
        val path = photo?.let { p -> storage.reference.child("profiles/$u/portrait_${System.currentTimeMillis()}.jpg").also { it.putPhoto(p) }.path }
        call("rider_updateProfile", changes + (if (path != null) mapOf("photoPath" to path) else emptyMap()))
    }

    override fun riderHistory(): Flow<List<RiderDelivery>> = uid()?.let { u ->
        db.collection("ledgers").document(u).collection("entries").whereEqualTo("type", "delivery_credit")
            .orderBy("at", Query.Direction.DESCENDING).limit(400).live().map { s -> s.documents.map { d ->
                RiderDelivery(d.getString("orderId") ?: "", d.getString("pickupArea") ?: "", d.getString("dropArea") ?: "", d.getString("pickup") ?: "",
                    d.getString("dropoff") ?: "", d.getString("item") ?: "", d.getLong("gross") ?: 0, d.getLong("platformFee") ?: 0, d.getLong("socialLevy") ?: 0,
                    d.getLong("bonus") ?: 0, (d.getLong("net") ?: 0) + (d.getLong("bonus") ?: 0), d.getDouble("km") ?: 0.0,
                    d.getTimestamp("at")?.toDate()?.time ?: 0, d.getString("podUrl"))
            } }.catch { emit(emptyList()) }
    } ?: flowOf(emptyList())

    override fun riderZones(): Flow<List<DeliveryZone>> = uid()?.let { u ->
        combine(db.collection("zones").whereEqualTo("isActive", true).live(), db.collection("riderZones").document(u).live()) { z, mine ->
            @Suppress("UNCHECKED_CAST") val active = mine.get("activeZoneIds") as? List<String> ?: emptyList()
            val primary = mine.getString("primaryZoneId") ?: active.firstOrNull()
            z.documents.map { d -> @Suppress("UNCHECKED_CAST") DeliveryZone(d.id, d.getString("name") ?: d.id, d.getString("city") ?: "Lusaka",
                d.get("neighbourhoods") as? List<String> ?: emptyList(), d.getDouble("radiusKm") ?: 5.0, d.id in active, d.id == primary) }
                .sortedWith(compareByDescending<DeliveryZone> { it.primary }.thenByDescending { it.active })
        }.catch { emit(emptyList()) }
    } ?: flowOf(emptyList())

    override suspend fun addZone(zoneId: String) {
        val u = uid() ?: return
        db.collection("riderZones").document(u).set(mapOf("activeZoneIds" to FieldValue.arrayUnion(zoneId), "updatedAt" to FieldValue.serverTimestamp()), SetOptions.merge()).kept()
    }

    override fun workingHours(): Flow<List<WorkingDay>> = uid()?.let { u ->
        db.collection("riderZones").document(u).live().map { d ->
            @Suppress("UNCHECKED_CAST") (d.get("workingHours") as? List<Map<String, Any?>>)?.map {
                WorkingDay((it["day"] as Number).toInt(), it["on"] == true, it["start"] as? String ?: "07:00", it["end"] as? String ?: "19:00") }
                ?.sortedBy { it.day } ?: WorkingDay.DEFAULT
        }.catch { emit(WorkingDay.DEFAULT) }
    } ?: flowOf(WorkingDay.DEFAULT)

    override suspend fun setWorkingHours(days: List<WorkingDay>) {
        val u = uid() ?: return
        db.collection("riderZones").document(u).set(mapOf("workingHours" to days.map { mapOf("day" to it.day, "on" to it.on, "start" to it.start, "end" to it.end) },
            "updatedAt" to FieldValue.serverTimestamp()), SetOptions.merge()).kept()
    }

    override suspend fun fileClaim(category: ClaimCategory, amountNgwee: Long, description: String, photo: Uri?): String {
        val u = uid() ?: throw BackendException("Please log in again.")
        val path = photo?.let { p -> storage.reference.child("claims/$u/${System.currentTimeMillis()}.jpg").also { it.putPhoto(p) }.path }
        return call("rider_fileClaim", mapOf("category" to category.name, "amountNgwee" to amountNgwee, "description" to description, "photoPath" to path))["claimId"] as String
    }

    override fun myClaims(): Flow<List<SocialFundClaim>> = uid()?.let { u ->
        db.collection("socialFundClaims").whereEqualTo("riderUid", u).orderBy("createdAt", Query.Direction.DESCENDING).limit(20).live().map { s -> s.documents.map {
            SocialFundClaim(it.id, it.getString("category") ?: "", it.getLong("amountNgwee") ?: 0, it.getString("description") ?: "", it.getString("status") ?: "PENDING",
                it.getTimestamp("createdAt")?.toDate()?.time ?: 0) } }.catch { emit(emptyList()) }
    } ?: flowOf(emptyList())

    override fun chatThreads(): Flow<List<ChatThread>> = uid()?.let { u ->
        db.collection("chats").whereArrayContains("participants", u).orderBy("lastAt", Query.Direction.DESCENDING).limit(30).live().map { s -> s.documents.map { d ->
            val kind = if (d.getString("buyerUid") != null && d.getString("buyerUid") != u && d.getString("kind") != "rider_seller") "buyer" else "seller"
            val ref = d.getString("orderId") ?: ""
            @Suppress("UNCHECKED_CAST") val unread = ((d.get("unread") as? Map<String, Number>)?.get(u))?.toInt() ?: 0
            ChatThread(d.id, if (kind == "buyer") "Buyer — $ref" else "Seller — ${d.getString("storeName") ?: ""} — $ref", kind, ref,
                d.getString("lastMessage") ?: "", d.getTimestamp("lastAt")?.toDate()?.time ?: 0, unread)
        } }.catch { emit(emptyList()) }
    } ?: flowOf(emptyList())

    override fun chatMessages(threadId: String): Flow<List<ChatMessage>> {
        val u = uid() ?: return flowOf(emptyList())
        db.collection("chats").document(threadId).collection("messages")
        return db.collection("chats").document(threadId).collection("messages").orderBy("at").limitToLast(200).live().map { s -> s.documents.map {
            ChatMessage(it.id, it.getString("text") ?: "", it.getString("senderUid") == u, it.getTimestamp("at")?.toDate()?.time ?: System.currentTimeMillis()) } }
            .catch { emit(emptyList()) }
    }

    override suspend fun sendChat(threadId: String, text: String) {
        val u = uid() ?: return
        db.collection("chats").document(threadId).collection("messages").add(mapOf("senderUid" to u, "text" to text.take(1000), "at" to FieldValue.serverTimestamp())).kept()
    }

    override fun notifications(): Flow<List<AppNotification>> = uid()?.let { u ->
        db.collection("notifications").document(u).collection("items").orderBy("createdAt", Query.Direction.DESCENDING).limit(100).live().map { s -> s.documents.map {
            AppNotification(it.id, it.getString("type") ?: "", it.getString("title") ?: "", it.getString("body") ?: "",
                it.getTimestamp("createdAt")?.toDate()?.time ?: 0, it.get("readAt") != null) } }.catch { emit(emptyList()) }
    } ?: flowOf(emptyList())

    override suspend fun demandMap(filter: String): DemandMap = DemoDemand.parse(call("rider_demandMap", mapOf("filter" to filter)))
    override suspend fun targetBonus(targetNgwee: Long, weekNetNgwee: Long): TargetBonus? = runCatching { TargetBonus.parse(call("rider_targetBonus", emptyMap<String, Any>())) }.getOrNull()
    override suspend fun setDemandAlerts(mode: String, groups: List<String>) { call("rider_setDemandAlerts", mapOf("mode" to mode, "groups" to groups)) }
    override suspend fun markNotificationsRead(ids: List<String>) {
        val u = uid() ?: return
        ids.chunked(400).forEach { part ->
            val b = db.batch()
            part.forEach { b.update(db.collection("notifications").document(u).collection("items").document(it), "readAt", FieldValue.serverTimestamp()) }
            runCatching { b.commit().kept() }
        }
    }

    override suspend fun withdrawFull(pin: String): WithdrawOutcome = withdrawFull(pin, java.util.UUID.randomUUID().toString())
    override suspend fun withdrawFull(pin: String, idempotencyKey: String): WithdrawOutcome {
        val r = call("wallet_withdraw", mapOf("pin" to pin, "idempotencyKey" to idempotencyKey))
        return WithdrawOutcome(r["withdrawalId"] as String, r["status"] as? String ?: "PENDING", (r["amountNgwee"] as? Number)?.toLong() ?: 0, r["message"] as? String ?: "")
    }
    override suspend fun walletStatement(fromMs: Long, toMs: Long): Map<*, *> = call("wallet_statement", mapOf("fromMs" to fromMs, "toMs" to toMs))
    override suspend fun walletStatementCsv(fromMs: Long, toMs: Long): Pair<String, String> =
        call("wallet_statement", mapOf("fromMs" to fromMs, "toMs" to toMs, "format" to "csv")).let { (it["filename"] as? String ?: "selo-statement.csv") to (it["csv"] as? String ?: "") }
    override suspend fun studioStart(listingId: String): String? = call("studio_start", mapOf("listingId" to listingId)).let { if (it["started"] == true) null else it["reason"] as? String }
    override suspend fun studioApply(listingId: String, apply: Boolean) { call("studio_apply", mapOf("listingId" to listingId, "apply" to apply)) }
    override suspend fun walletStatus(): WalletStatus {
        val r = call("wallet_status", emptyMap())
        val a = r["active"] as? Map<*, *>
        return WalletStatus((r["availableNgwee"] as? Number)?.toLong() ?: 0, (r["lockedNgwee"] as? Number)?.toLong() ?: 0, (r["minNgwee"] as? Number)?.toLong() ?: 2_000,
            r["block"] as? String, a?.let { ActiveWithdrawal(it["id"] as String, it["status"] as? String ?: "", (it["amountNgwee"] as? Number)?.toLong() ?: 0, it["message"] as? String) })
    }
    override suspend fun setPayoutWallet(msisdn: String) { call("wallet_setPayout", mapOf("msisdn" to msisdn)) }
    override suspend fun deletionCheck(): DeletionCheck = call("account_deletion", mapOf("action" to "check")).let { r ->
        DeletionCheck(deletionBlockers(r["blockers"]), (r["balanceNgwee"] as? Number)?.toLong() ?: 0, r["smallBalance"] == true,
            (r["creditsNgwee"] as? Number)?.toLong() ?: 0, (r["scheduledForMs"] as? Number)?.toLong(), (r["retainDays"] as? Number)?.toInt() ?: 365)
    }
    override suspend fun deleteAccount(pin: String, acceptSmallBalance: Boolean): DeletionResult {
        val r = call("account_deletion", mapOf("action" to "delete", "pin" to pin, "acceptSmallBalance" to acceptSmallBalance))
        return when (r["status"]) {
            "DELETED" -> {
                // Not logout(): that would write this phone's push settings to an account that no longer exists.
                selo.Nachipa01.push.RiderOnlineService.stop(appContext); selo.Nachipa01.push.JobAlert.dismiss(appContext)
                runCatching { com.google.firebase.messaging.FirebaseMessaging.getInstance().deleteToken().await() }
                auth.signOut(); session = null; selo.Nachipa01.domain.Fees.currency = "ZMW"; selo.Nachipa01.domain.Cities.useCountry(null, null)
                DeletionResult.Deleted
            }
            "SMALL_BALANCE" -> DeletionResult.SmallBalance((r["balanceNgwee"] as? Number)?.toLong() ?: 0)
            "BLOCKED" -> DeletionResult.Blocked(deletionBlockers(r["blockers"]))
            else -> throw BackendException("Something went wrong. Please try again.")
        }
    }
    override suspend fun cancelDeletion() { call("account_deletion", mapOf("action" to "cancel")) }
    override suspend fun changePin(currentPin: String, newPin: String) { call("auth_changePin", mapOf("currentPin" to currentPin, "newPin" to newPin)) }
    override suspend fun updateSecurityQuestions(pin: String, answers: List<QuestionAnswer>) {
        call("auth_updateSecurityQuestions", mapOf("pin" to pin, "answers" to answers.map { mapOf("questionId" to it.questionId, "answer" to it.answer) }))
    }
    override suspend fun reportIncident(r: IncidentReport): String {
        val u = uid() ?: throw BackendException("Please log in again.")
        val path = r.photo?.let { p -> storage.reference.child("incidents/$u/${System.currentTimeMillis()}.jpg").also { it.putPhoto(p) }.path }
        return call("incident_report", mapOf("type" to r.type, "description" to r.description, "orderRef" to r.orderRef, "photoPath" to path))["incidentId"] as String
    }
    override suspend fun supportStatus(): Pair<Boolean, Int> = runCatching {
        val d = db.collection("platformConfig").document("support").get().await()
        (d.getBoolean("liveChatOnline") ?: false) to ((d.getLong("avgResponseMin") ?: 10).toInt())
    }.getOrDefault(false to 10)

    override suspend fun locateStops(orderIds: List<String>): Map<String, Pair<selo.Nachipa01.domain.route.LatLng?, selo.Nachipa01.domain.route.LatLng?>> {
        if (orderIds.isEmpty()) return emptyMap()
        @Suppress("UNCHECKED_CAST") val res = call("route_locate", mapOf("orderIds" to orderIds))["stops"] as? Map<String, Map<String, Any?>> ?: return emptyMap()
        fun ll(v: Any?) = (v as? Map<*, *>)?.let { m -> val a = (m["lat"] as? Number)?.toDouble(); val b = (m["lng"] as? Number)?.toDouble()
            if (a != null && b != null) selo.Nachipa01.domain.route.LatLng(a, b) else null }
        return res.mapValues { (_, v) -> ll(v["pickup"]) to ll(v["dropoff"]) }
    }

    override suspend fun directions(origin: selo.Nachipa01.domain.route.LatLng, stops: List<selo.Nachipa01.domain.route.Stop>, vehicle: String): selo.Nachipa01.domain.route.Directions {
        val res = call("route_directions", mapOf("origin" to mapOf("lat" to origin.lat, "lng" to origin.lng), "vehicle" to vehicle,
            "stops" to stops.filter { it.at != null }.map { s -> mapOf("lat" to s.at!!.lat, "lng" to s.at.lng, "orderId" to s.orderId, "type" to s.type.name) }))
        @Suppress("UNCHECKED_CAST") val steps = (res["steps"] as? List<Map<String, Any?>> ?: emptyList()).map {
            selo.Nachipa01.domain.route.NavStep(it["instruction"] as? String ?: "", it["maneuver"] as? String ?: "straight",
                (it["distanceM"] as? Number)?.toInt() ?: 0, (it["durationS"] as? Number)?.toInt() ?: 0,
                selo.Nachipa01.domain.route.NavigationEngine.decodePolyline(it["polyline"] as? String ?: ""), (it["legIndex"] as? Number)?.toInt() ?: 0)
        }
        val t = res["traffic"] as? Map<*, *>
        @Suppress("UNCHECKED_CAST") val segs = (t?.get("segments") as? List<Map<String, Any?>>).orEmpty().map {
            selo.Nachipa01.domain.route.TrafficSegment(selo.Nachipa01.domain.route.NavigationEngine.decodePolyline(it["polyline"] as? String ?: ""), it["speed"] as? String ?: "NORMAL") }
        return selo.Nachipa01.domain.route.Directions(steps, (res["distanceM"] as? Number)?.toInt() ?: steps.sumOf { it.distanceM },
            (res["durationS"] as? Number)?.toInt() ?: steps.sumOf { it.durationS }, res["source"] as? String ?: "google",
            segs, t?.get("level") as? String ?: "unknown", (t?.get("delayS") as? Number)?.toInt() ?: 0, (res["alternatives"] as? Number)?.toInt() ?: 0)
    }
    override suspend fun mediaUrl(path: String): String? = runCatching { storage.reference.child(path).downloadUrl.await().toString() }.getOrNull()

    /* ======================================================== v6.4 address system */
    @Suppress("UNCHECKED_CAST")
    private fun Map<*, *>.toPlace(): Place = Place(this["id"] as? String ?: "", this["label"] as? String ?: "", this["address"] as? String ?: "",
        (this["lat"] as Number).toDouble(), (this["lng"] as Number).toDouble(), this["cityId"] as? String, this["cityName"] as? String, this["neighbourhood"] as? String,
        this["inServiceArea"] != false, this["approximate"] == true, (this["id"] as? String)?.takeIf { it.startsWith("addr:") }, this["placeId"] as? String, this["landmark"] as? String)
    private fun Place.wire() = mapOf("label" to label, "address" to address, "lat" to lat, "lng" to lng, "neighbourhood" to neighbourhood, "addressId" to addressId, "landmark" to landmark,
        "unit" to unit, "road" to road)

    private var preAuth: Map<String, String>? = null
    override fun setPreAuth(msisdn: String?, otpToken: String?) { preAuth = if (msisdn != null && otpToken != null) mapOf("msisdn" to msisdn, "otpToken" to otpToken) else null }
    private fun geo(m: Map<String, Any?>) = if (auth.currentUser == null && preAuth != null) m + ("preauth" to preAuth) else m

    override suspend fun addressSuggestions(input: String, cityId: String?, nearLat: Double?, nearLng: Double?): List<AddressSuggestion> {
        val cacheCity = listOfNotNull(cityId, nearLat?.let { "%.2f,%.2f".format(it, nearLng) }).joinToString("@").ifBlank { null }
        selo.Nachipa01.data.maps.PlacesCache.get(input, cacheCity)?.let { return it }
        @Suppress("UNCHECKED_CAST") val r = call("geo_autocomplete", geo(mapOf("input" to input, "cityId" to cityId, "sessionToken" to selo.Nachipa01.data.maps.PlacesCache.sessionToken,
            "near" to if (nearLat != null && nearLng != null) mapOf("lat" to nearLat, "lng" to nearLng) else null)))
        val list = (r["suggestions"] as? List<Map<String, Any?>> ?: emptyList()).map { AddressSuggestion(it["id"] as String, it["label"] as? String ?: "", it["secondary"] as? String ?: "",
            it["source"] as? String ?: "", (it["distanceM"] as? Number)?.toInt()) }
        if (r["degraded"] != true) selo.Nachipa01.data.maps.PlacesCache.put(input, cacheCity, list)
        return list
    }
    override suspend fun placeDetails(id: String) = call("geo_details", geo(mapOf("id" to id))).toPlace().also { selo.Nachipa01.data.maps.PlacesCache.endSession() }
    override suspend fun reverseGeocode(lat: Double, lng: Double) = call("geo_reverse", geo(mapOf("lat" to lat, "lng" to lng))).toPlace()
    override suspend fun saveMyLocation(p: Place) { call("location_save", mapOf("address" to p.address, "label" to p.label, "latitude" to p.lat, "longitude" to p.lng,
        "placeId" to p.placeId, "source" to "user")) }
    @Suppress("UNCHECKED_CAST")
    override suspend fun myPinnedPlaces(): List<Pair<String, Place>> =
        (call("parcel_myPlaces", emptyMap())["places"] as? List<Map<String, Any?>> ?: emptyList()).mapNotNull { m ->
            val lat = (m["lat"] as? Number)?.toDouble() ?: return@mapNotNull null; val lng = (m["lng"] as? Number)?.toDouble() ?: return@mapNotNull null
            val c = selo.Nachipa01.domain.Cities.cityOf(lat, lng)
            (m["kind"] as? String ?: "home") to Place(m["id"] as? String ?: "pin", m["label"] as? String ?: "", m["address"] as? String ?: "", lat, lng, c?.id, c?.name,
                selo.Nachipa01.domain.Cities.nearestNeighbourhood(lat, lng), c != null, landmark = m["landmark"] as? String, unit = m["unit"] as? String,
                road = m["road"] as? String, directions = m["directions"] as? String)
        }
    /**
     * One phone per account: the server writes users/{uid}.phoneSession.sid at each phone login and puts the same id in
     * that phone's token. When the stored id changes to someone else's, this phone has been replaced.
     */
    override fun sessionReplaced(): Flow<Boolean> = kotlinx.coroutines.flow.callbackFlow {
        val u = auth.currentUser ?: run { close(); return@callbackFlow }
        val mine = runCatching { u.getIdToken(false).await().claims["sid"] as? String }.getOrNull()
        if (mine == null) { awaitClose { }; return@callbackFlow } // signed in before this check existed: nothing to compare
        val reg = db.collection("users").document(u.uid).addSnapshotListener { s, _ ->
            // Keeps the saved copy as fresh as the profile itself (e.g. a seller approved while the app is open).
            if (s?.exists() == true) savedSession.save(s.toSession())
            val current = (s?.get("phoneSession") as? Map<*, *>)?.get("sid") as? String
            if (current != null && current != mine) trySend(true)
        }
        awaitClose { reg.remove() }
    }
    override suspend fun saveShopSpot(p: Place, accuracyM: Float?, area: String, standNo: String, road: String, landmark: String): String? =
        call("location_save", mapOf("address" to p.address, "label" to p.label, "latitude" to p.lat, "longitude" to p.lng, "placeId" to p.placeId, "source" to "shop_pin",
            "accuracyM" to accuracyM?.toDouble(), "shop" to mapOf("area" to area, "standNo" to standNo, "road" to road, "landmark" to landmark, "confirmedOnMap" to true)))["directions"] as? String
    override suspend fun shopProfile(sellerUid: String): ShopProfile = orOffline({ liveShop(sellerUid) }) {
        val ls = cachedListings(OfflineCatalog.all().filter { it["sellerUid"] == sellerUid })
        ShopProfile(sellerUid, ls.firstOrNull()?.sellerName ?: "Shop", false, null, null, "Offline · products you've already seen", ls)
    }
    private suspend fun liveShop(sellerUid: String): ShopProfile {
        val r = call("shop_profile", mapOf("sellerUid" to sellerUid))
        @Suppress("UNCHECKED_CAST") val ls = (r["listings"] as? List<Map<*, *>>).orEmpty().map { it.toListing() }
        return ShopProfile(sellerUid, r["name"] as? String ?: "", r["verified"] == true, r["photoUrl"] as? String, r["bannerUrl"] as? String, r["address"] as? String ?: "", ls)
    }
    override suspend fun setProfilePhoto(uri: android.net.Uri): String {
        val u = uid() ?: throw BackendException("Please log in again.")
        val ref = storage.reference.child("profiles/$u/photo-${UUID.randomUUID()}.jpg")
        ref.putPhoto(uri)
        val url = ref.downloadUrl.await().toString()
        db.collection("users").document(u).update("photoUrl", url).kept()
        return url
    }
    @Suppress("UNCHECKED_CAST")
    override suspend fun receipts(refId: String?): List<Receipt> {
        val r = call("receipt_get", mapOf("refId" to refId))
        return (r["receipts"] as? List<Map<String, Any?>>).orEmpty().map { x ->
            Receipt(x["id"] as String, x["number"] as? String ?: "", x["kind"] as? String ?: "", x["refId"] as? String ?: "", x["issuerNote"] as? String ?: "",
                x["payerName"] as? String ?: "", (x["onBehalfOf"] as? Map<*, *>)?.get("name") as? String ?: "",
                (x["lines"] as? List<Map<String, Any?>>).orEmpty().map { l -> ReceiptLine(l["label"] as? String ?: "", (l["amountNgwee"] as? Number)?.toLong() ?: 0, l["onBehalfOf"] as? String) },
                (x["totalNgwee"] as? Number)?.toLong() ?: 0, x["method"] as? String ?: "", x["wallet"] as? String ?: "", (x["paidAt"] as? Number)?.toLong() ?: 0,
                x["paymentReference"] as? String ?: "", x["token"] as? String ?: "")
        }
    }
    override suspend fun nearbyStores(lat: Double, lng: Double): List<StoreLocation> {
        val cells = selo.Nachipa01.domain.GeoHash.cellsAround(lat, lng)
        return db.collection("stores").whereIn("geohash5", cells).whereEqualTo("active", true).limit(300).get().await().documents.mapNotNull { d ->
            val la = d.getDouble("latitude") ?: return@mapNotNull null; val ln = d.getDouble("longitude") ?: return@mapNotNull null
            StoreLocation(d.id, d.getString("name") ?: "", d.getString("address") ?: "", la, ln) }
    }
    override suspend fun nearbyPlaces(lat: Double, lng: Double): PlacesResult {
        val r = call("places_nearby", mapOf("lat" to lat, "lng" to lng))
        val list = (r["places"] as? List<*>).orEmpty().mapNotNull { x -> (x as? Map<*, *>)?.let { m ->
            val la = (m["lat"] as? Number)?.toDouble() ?: return@let null; val ln = (m["lng"] as? Number)?.toDouble() ?: return@let null
            MapPlace(m["id"] as? String ?: return@let null, m["name"] as? String ?: "", m["cat"] as? String ?: "", la, ln) } }
        return PlacesResult(list, r["attribution"] as? String ?: "© OpenStreetMap contributors", r["stale"] == true, r["unavailable"] == true)
    }
    override suspend fun routeDistance(from: Place, to: Place): RouteDistance {
        val r = call("geo_distance", mapOf("from" to mapOf("lat" to from.lat, "lng" to from.lng), "to" to mapOf("lat" to to.lat, "lng" to to.lng)))
        return RouteDistance((r["distanceKm"] as Number).toDouble(), (r["durationMin"] as Number).toInt(), r["approximate"] == true, r["sameCity"] != false, r["fromCity"] as? String)
    }
    override suspend fun savePlace(p: Place, source: String): String =
        "addr:" + call("address_save", mapOf("label" to p.label, "address" to p.address, "lat" to p.lat, "lng" to p.lng, "source" to source, "approximate" to p.approximate,
            "placeId" to p.placeId))["id"] as String
    override fun savedAddresses(): Flow<List<SavedAddress>> = uid()?.let { u ->
        db.collection("users").document(u).collection("addresses").live().map { s -> s.documents.map { d ->
            SavedAddress(d.id, d.getString("nickname") ?: "", Place(d.getString("addressId") ?: d.id, d.getString("label") ?: "", d.getString("address") ?: "",
                d.getDouble("lat") ?: 0.0, d.getDouble("lng") ?: 0.0, d.getString("cityId"), selo.Nachipa01.domain.Cities.byId(d.getString("cityId"))?.name,
                null, true, false, d.getString("addressId")), d.getBoolean("isDefault") == true) } }.catch { emit(emptyList()) }
    } ?: flowOf(emptyList())
    override suspend fun saveMyAddress(nickname: String, p: Place, makeDefault: Boolean): String {
        val u = uid() ?: throw BackendException("Please log in again.")
        // The shared address book is optional here: don't hold the save for it on a poor connection.
        val addressId = runCatching { kotlinx.coroutines.withTimeoutOrNull(8_000) { savePlace(p) } }.getOrNull()
        val col = db.collection("users").document(u).collection("addresses")
        val ref = col.document(); val batch = db.batch()
        if (makeDefault) runCatching { kotlinx.coroutines.withTimeoutOrNull(5_000) { col.whereEqualTo("isDefault", true).get().await() }
            ?: col.whereEqualTo("isDefault", true).get(com.google.firebase.firestore.Source.CACHE).await() }.getOrNull()?.documents?.forEach { batch.update(it.reference, "isDefault", false) }
        batch.set(ref, mapOf("nickname" to nickname.take(40), "label" to p.label, "address" to p.address, "lat" to p.lat, "lng" to p.lng, "cityId" to p.cityId,
            "addressId" to addressId, "isDefault" to makeDefault, "updatedAt" to FieldValue.serverTimestamp()))
        batch.commit().kept()
        return ref.id
    }
    override suspend fun deleteMyAddress(id: String) { uid()?.let { db.collection("users").document(it).collection("addresses").document(id).delete().kept() } }
    override suspend fun orderQuote(items: List<OrderItem>, dropoff: Place?, pickupSms: Boolean, smsCouponCode: String?, fulfilment: String, vehicleCategory: String?, promoCode: String?): OrderQuoteResult {
        val r = call("order_quote", mapOf("items" to items.map { mapOf("listingId" to it.listingId, "qty" to it.qty, "mods" to it.mods, "variantId" to it.variantId) },
            "dropoffGeo" to dropoff?.let { mapOf("lat" to it.lat, "lng" to it.lng) }, "fulfilment" to fulfilment,
            "pickupSms" to pickupSms, "smsCouponCode" to smsCouponCode, "vehicleCategory" to vehicleCategory, "promoCode" to promoCode))
        val fb = r["feeBreakdown"] as? Map<*, *>
        val promo = r["promo"] as? Map<*, *>
        val rest = r["restaurant"] as? Map<*, *>
        val pay = r["payment"] as? Map<*, *>
        fun l(k: String) = (r[k] as? Number)?.toLong() ?: 0
        @Suppress("UNCHECKED_CAST")
        return OrderQuoteResult(l("goodsNgwee"), l("deliveryNgwee"), l("serviceFeeNgwee"), l("processingFeeNgwee"), l("totalNgwee"), (r["distanceKm"] as? Number)?.toDouble() ?: 0.0,
            r["approximate"] == true, (r["etaMin"] as? Number)?.toInt() ?: 0, r["unavailable"] as? List<String> ?: emptyList(),
            fullGoodsNgwee = (r["fullGoodsNgwee"] as? Number)?.toLong() ?: l("goodsNgwee"), savingsNgwee = l("savingsNgwee"),
            deals = (r["deals"] as? List<Map<*, *>>).orEmpty().map { (it["title"] as? String ?: "Deal") to ((it["savingNgwee"] as? Number)?.toLong() ?: 0) },
            freeItems = (r["freeItems"] as? List<Map<*, *>>).orEmpty().map { "${(it["qty"] as? Number)?.toInt() ?: 1} × ${it["title"]} free" },
            pickupSmsFeeNgwee = l("pickupSmsFeeNgwee"), smsCouponDiscountNgwee = l("smsCouponDiscountNgwee"),
            pickupSmsPriceNgwee = (r["pickupSmsAvailableFeeNgwee"] as? Number)?.toLong() ?: 150, smsCouponProblem = r["smsCouponProblem"] as? String,
            modsNgwee = (rest?.get("modsNgwee") as? Number)?.toLong() ?: 0, branchName = rest?.get("branchName") as? String, fulfilment = rest?.get("mode") as? String ?: fulfilment,
            vehicleCategory = r["vehicleCategory"] as? String, vehicleLabel = fb?.get("vehicle") as? String,
            vehicleOptions = (r["vehicleOptions"] as? List<Map<*, *>>).orEmpty().mapNotNull { o -> (o["categoryId"] as? String)?.let { VehicleOption(it, o["label"] as? String ?: it, (o["deliveryNgwee"] as? Number)?.toLong() ?: 0) } },
            deliverySurcharges = (fb?.get("surcharges") as? List<Map<*, *>>).orEmpty().map { (it["label"] as? String ?: "Surcharge") to ((it["ngwee"] as? Number)?.toLong() ?: 0) },
            promoCode = promo?.get("code") as? String, promoMessage = promo?.get("message") as? String, promoProblem = r["promoProblem"] as? String,
            normalDeliveryNgwee = (promo?.get("normalDeliveryNgwee") as? Number)?.toLong(),
            handover = r["handover"] as? String, handoverProblem = r["handoverProblem"] as? String,
            payments = (pay?.get("payments") as? Number)?.toInt() ?: 1, payLimitNgwee = (pay?.get("limitMinor") as? Number)?.toLong(),
            firstPaymentNgwee = (pay?.get("firstMinor") as? Number)?.toLong() ?: l("totalNgwee"), payHours = (pay?.get("hours") as? Number)?.toInt() ?: 72)
    }
    override suspend fun orderPickupCode(orderId: String): String? = call("order_pickupCode", mapOf("orderId" to orderId))["code"] as? String

    /* ======================================================== v6.4 parcels */
    @Suppress("UNCHECKED_CAST")
    override suspend fun parcelQuote(pickup: Place, dropoff: Place, insured: Boolean, declaredNgwee: Long, pickupSms: Boolean, smsCouponCode: String?, weightBand: String?, vehicleCategory: String?): ParcelQuoteResult {
        val r = call("parcel_quote", mapOf("pickup" to pickup.wire(), "dropoff" to dropoff.wire(), "insured" to insured, "declaredValueNgwee" to declaredNgwee,
            "pickupSms" to pickupSms, "smsCouponCode" to smsCouponCode, "weightBand" to weightBand, "vehicleCategory" to vehicleCategory))
        fun l(k: String) = (r[k] as? Number)?.toLong() ?: 0
        return ParcelQuoteResult((r["distanceKm"] as Number).toDouble(), r["approximate"] == true, l("deliveryFeeNgwee"), l("serviceFeeNgwee"), l("insuranceNgwee"),
            l("totalNgwee"), (r["etaMin"] as? Number)?.toInt() ?: 0, r["cityName"] as? String ?: "",
            pickupSmsFeeNgwee = l("pickupSmsFeeNgwee"), smsCouponDiscountNgwee = l("smsCouponDiscountNgwee"),
            pickupSmsPriceNgwee = (r["pickupSmsAvailableFeeNgwee"] as? Number)?.toLong() ?: 150, smsCouponProblem = r["smsCouponProblem"] as? String,
            vehicleCategory = r["vehicleCategory"] as? String, vehicleLabel = r["vehicleLabel"] as? String,
            vehicleOptions = (r["vehicleOptions"] as? List<Map<*, *>>).orEmpty().mapNotNull { o -> (o["categoryId"] as? String)?.let { VehicleOption(it, o["label"] as? String ?: it,
                (o["deliveryNgwee"] as? Number)?.toLong() ?: 0, (o["totalNgwee"] as? Number)?.toLong() ?: 0, (o["maxKg"] as? Number)?.toInt() ?: 0) } },
            size = r["size"] as? String ?: "small", heavyNgwee = l("heavyNgwee"),
            payAtPickup = r["payAtPickup"] == true, payWindowMin = (r["payWindowMin"] as? Number)?.toInt() ?: 10,
            pickupKm = (r["pickupKm"] as? Number)?.toDouble(), reachKm = ((r["pickupReach"] as? Map<*, *>)?.takeIf { it["on"] != false }?.get("maxKm") as? Number)?.toDouble(),
            surcharges = (r["surcharges"] as? List<Map<*, *>>).orEmpty().map { (it["label"] as? String ?: "Surcharge") to ((it["ngwee"] as? Number)?.toLong() ?: 0) })
    }
    override suspend fun createParcel(r: NewParcel): String = call("parcel_create", mapOf("pickup" to r.pickup.wire(), "dropoff" to r.dropoff.wire(),
        "weightBand" to r.weightBand, "description" to r.description, "category" to r.category, "handlingNotes" to r.handlingNotes,
        "receiver" to mapOf("name" to r.receiverName, "msisdn" to r.receiverMsisdn), "deliveryInstructions" to r.deliveryInstructions,
        "insured" to r.insured, "declaredValueNgwee" to r.declaredValueNgwee, "walletMsisdn" to r.walletMsisdn, "scheduledFor" to r.scheduledFor,
        "notifyReceiverOnPickup" to r.notifyReceiverOnPickup, "smsCouponCode" to r.smsCouponCode, "useGrowthCredits" to r.useGrowthCredits,
        "intertown" to r.intertownRouteId?.let { mapOf("routeId" to it, "mode" to r.intertownMode) },
        "vehicleCategory" to r.vehicleCategory, "expectedDeliveryNgwee" to r.expectedDeliveryNgwee, "bodyType" to r.bodyType))["parcelId"] as String

    @Suppress("UNCHECKED_CAST")
    override suspend fun intertownRoutes(): List<IntertownRoute> {
        val r = call("intertown_routes", emptyMap())
        return (r["routes"] as? List<Map<String, Any?>> ?: emptyList()).mapNotNull { x ->
            val f = x["from"] as? Map<String, Any?> ?: return@mapNotNull null; val t = x["to"] as? Map<String, Any?> ?: return@mapNotNull null
            IntertownRoute(x["routeId"] as String, f["cityId"] as? String ?: "", f["city"] as? String ?: "", f["name"] as? String ?: "", f["address"] as? String,
                t["cityId"] as? String ?: "", t["city"] as? String ?: "", t["name"] as? String ?: "", t["address"] as? String,
                (x["transitHours"] as? Number)?.toDouble() ?: 0.0, x["schedule"] as? String ?: "")
        }
    }
    override suspend fun intertownQuote(routeId: String, mode: String, pickup: Place, dropoff: Place?, weightBand: String, insured: Boolean, declaredNgwee: Long): ParcelQuoteResult {
        val r = call("intertown_quote", mapOf("routeId" to routeId, "mode" to mode, "pickup" to pickup.wire(), "dropoff" to dropoff?.wire(), "weightBand" to weightBand,
            "insured" to insured, "declaredValueNgwee" to declaredNgwee))
        fun l(k: String) = (r[k] as? Number)?.toLong() ?: 0
        return ParcelQuoteResult(0.0, r["approximate"] == true, l("firstMileNgwee") + l("linehaulNgwee") + l("lastMileNgwee"), l("serviceFeeNgwee"), l("insuranceNgwee"),
            l("totalNgwee"), (r["etaMin"] as? Number)?.toInt() ?: 0, "${r["from"] ?: ""} → ${r["to"] ?: ""}")
    }

    @Suppress("UNCHECKED_CAST")
    private fun DocumentSnapshot.toParcel(me: String?): Parcel {
        fun pl(k: String): Place { val m = get(k) as? Map<String, Any?> ?: emptyMap()
            return Place(k, m["label"] as? String ?: "", m["address"] as? String ?: "", (m["lat"] as? Number)?.toDouble() ?: 0.0, (m["lng"] as? Number)?.toDouble() ?: 0.0,
                getString("cityId"), getString("cityName"), m["neighbourhood"] as? String, landmark = m["landmark"] as? String, unit = m["unit"] as? String,
                road = m["road"] as? String, directions = m["directions"] as? String) }
        val f = get("fees") as? Map<String, Any?> ?: emptyMap(); fun fl(k: String) = (f[k] as? Number)?.toLong() ?: 0
        val r = (get("codeRecipient") ?: get("receiver")) as? Map<String, Any?> ?: emptyMap()
        val geo = get("riderGeo") as? Map<String, Any?>
        val tl = (get("timeline") as? Map<String, Any?>)?.mapNotNull { (k, v) -> (v as? com.google.firebase.Timestamp)?.let { TimelineEvent(k, it.toDate().time) } }?.sortedBy { it.at } ?: emptyList()
        return Parcel(id, ParcelStatus.from(getString("status")), getString("senderUid") == me, getString("senderName") ?: "", pl("pickup"), if (getString("senderUid") == me && get("finalDropoff") != null) pl("finalDropoff") else pl("dropoff"),
            getString("weightBand") ?: "", getString("description") ?: "", getString("category") ?: "", r["name"] as? String ?: "", r["msisdn"] as? String ?: "",
            getString("deliveryInstructions") ?: "", getDouble("distanceKm") ?: 0.0, getBoolean("distanceApproximate") == true, (getLong("etaMin") ?: 0).toInt(),
            fl("deliveryNgwee"), fl("sendingNgwee") - (getLong("creditAppliedNgwee") ?: 0), fl("insuranceNgwee"), fl("totalNgwee"),
            getString("riderName"), getString("riderPlate"), (geo?.get("lat") as? Number)?.toDouble(), (geo?.get("lng") as? Number)?.toDouble(),
            getString("paymentStatus") ?: "PENDING", getString("paymentFailure"), getString("walletMsisdn"), getString("codeSummary.state"), getString("codeSummary.channel"),
            getTimestamp("unavailable.deadline")?.toDate()?.time, getString("unavailable.response"),
            getString("trackingToken")?.let { "${BuildConfig.TRACKING_BASE_URL}$it" }, getTimestamp("createdAt")?.toDate()?.time ?: 0,
            getTimestamp("deliveredAt")?.toDate()?.time, getTimestamp("scheduledFor")?.toDate()?.time, tl, getString("returnStatus"),
            getString("trackingPolyline"), getLong("navigation.estimatedMinutes")?.toInt(),
            pickupSmsNgwee = fl("pickupSmsNgwee"), smsCouponDiscountNgwee = fl("smsCouponDiscountNgwee"),
            payAt = getString("payAt") ?: "BOOKING", payDueByMs = getLong("payDueByMs"))
    }
    override fun myParcels(): Flow<List<Parcel>> = uid()?.let { u ->
        combine(db.collection("parcels").whereEqualTo("senderUid", u).orderBy("createdAt", Query.Direction.DESCENDING).limit(50).live(),
            db.collection("parcels").whereEqualTo("receiver.uid", u).orderBy("createdAt", Query.Direction.DESCENDING).limit(50).live()) { a, b ->
            (a.documents + b.documents).distinctBy { it.id }.map { it.toParcel(u) }.sortedByDescending { it.createdAt }
        }.catch { emit(emptyList()) }
    } ?: flowOf(emptyList())
    override fun parcel(id: String): Flow<Parcel?> = db.collection("parcels").document(id).live().map { if (it.exists()) it.toParcel(uid()) else null }.catch { emit(null) }
    override fun parcelPickupPin(id: String): Flow<String?> = db.collection("parcels").document(id).collection("private").document("pickup").live()
        .map { it.getString("pin") }.catch { emit(null) }
    override suspend fun retryParcelPayment(id: String, walletMsisdn: String) { call("parcel_retryPayment", mapOf("parcelId" to id, "walletMsisdn" to walletMsisdn)) }
    override suspend fun cancelParcel(id: String) = (call("parcel_cancel", mapOf("parcelId" to id))["refundedNgwee"] as? Number)?.toLong() ?: 0
    override suspend fun editParcelReceiver(id: String, name: String, msisdn: String) { call("parcel_editReceiver", mapOf("parcelId" to id, "name" to name, "msisdn" to msisdn)) }
    override suspend fun confirmParcelPickup(id: String, pin: String) { call("rider_confirmPickup", mapOf("parcelId" to id, "pin" to pin)) }
    override suspend fun setRiderAreas(cityId: String, neighbourhoods: List<String>, wholeCity: Boolean) {
        call("rider_setAreas", mapOf("cityId" to cityId, "neighbourhoods" to neighbourhoods, "wholeCity" to wholeCity)) }
    @Suppress("UNCHECKED_CAST")
    override suspend fun riderAreas(): RiderAreas? {
        val d = db.collection("riderAreas").document(uid() ?: return null).get().await()
        if (!d.exists()) return null
        return RiderAreas(d.getString("cityId") ?: "", d.getString("cityName") ?: "", d.getBoolean("wholeCity") == true, (d.get("neighbourhoods") as? List<String>).orEmpty())
    }
    override suspend fun pingLocation(lat: Double, lng: Double, accuracy: Float?, trail: List<Triple<Double, Double, Long>>) { runCatching { call("rider_ping", mapOf("lat" to lat, "lng" to lng, "accuracy" to accuracy?.toDouble(),
        "trail" to trail.map { (la, lo, t) -> mapOf("lat" to la, "lng" to lo, "t" to t) })) } }

    /* ======================================================== v6.4 delivery confirmation */
    private fun pos(lat: Double?, lng: Double?) = if (lat != null && lng != null) mapOf("lat" to lat, "lng" to lng) else null
    override suspend fun requestDeliveryCode(kind: String, id: String, lat: Double?, lng: Double?, resend: Boolean, smsOnly: Boolean): CodeRequestResult {
        val r = call("requestDeliveryCode", mapOf("kind" to kind, "orderId" to id, "position" to pos(lat, lng), "resend" to resend, "smsOnly" to smsOnly))
        return CodeRequestResult(r["state"] as? String ?: "sent", r["channel"] as? String ?: "", (r["expiresAt"] as? Number)?.toLong() ?: 0,
            (r["attemptsLeft"] as? Number)?.toInt() ?: 5, (r["codesLeft"] as? Number)?.toInt() ?: 0)
    }
    override suspend fun verifyDeliveryCode(kind: String, id: String, code: String, lat: Double?, lng: Double?): CodeVerifyResult {
        val r = call("verifyDeliveryCode", mapOf("kind" to kind, "orderId" to id, "code" to code, "position" to pos(lat, lng)))
        return CodeVerifyResult(r["result"] as? String ?: "no_code", (r["attemptsLeft"] as? Number)?.toInt(), (r["riderEarningsNgwee"] as? Number)?.toLong())
    }
    override suspend fun receiverUnavailable(kind: String, id: String, lat: Double?, lng: Double?) =
        (call("receiverUnavailable", mapOf("kind" to kind, "orderId" to id, "position" to pos(lat, lng)))["deadline"] as? Number)?.toLong() ?: 0
    override suspend fun respondUnavailable(kind: String, id: String, action: String, name: String?, msisdn: String?) {
        call("senderRespondUnavailable", mapOf("kind" to kind, "orderId" to id, "action" to action, "name" to name, "msisdn" to msisdn))
    }
    override suspend fun confirmReceipt(kind: String, id: String) { call("confirmReceipt", mapOf("kind" to kind, "orderId" to id)) }
    override suspend fun rateDelivery(kind: String, id: String, stars: Int, comment: String) { call("delivery_rate", mapOf("kind" to kind, "orderId" to id, "stars" to stars, "comment" to comment)) }
    override suspend fun reportIssue(kind: String, id: String, type: String, description: String) =
        call("delivery_reportIssue", mapOf("kind" to kind, "orderId" to id, "type" to type, "description" to description))["disputeId"] as String
    override suspend fun ackDeliveryCode(kind: String, id: String) { runCatching { call("deliveryCode_ack", mapOf("kind" to kind, "orderId" to id)) } }
    override suspend fun attachProofOfDelivery(kind: String, id: String, photo: Uri) {
        val u = uid() ?: return
        val ref = storage.reference.child("pod/$id/${u}_${System.currentTimeMillis()}.jpg")
        ref.putPhoto(photo)
        call("delivery_attachPod", mapOf("kind" to kind, "orderId" to id, "photoPath" to ref.path))
    }

    /* ======================================================== v6.4 account + support */
    override suspend fun sendSignupOtp(msisdn: String, appContext: String): OtpChallenge {
        val r = call("auth_sendOtp", mapOf("msisdn" to msisdn, "appContext" to appContext))
        return OtpChallenge(r["pinId"] as String, (r["expiresInSeconds"] as? Number)?.toInt() ?: 600, (r["resendAfterSeconds"] as? Number)?.toInt() ?: 60)
    }
    override suspend fun verifySignupOtp(msisdn: String, pinId: String, pin: String) =
        call("auth_verifyOtp", mapOf("msisdn" to msisdn, "pinId" to pinId, "pin" to pin))["otpToken"] as String
    @Suppress("UNCHECKED_CAST")
    override suspend fun myQuestions(): List<SecurityQuestion> = (call("auth_myQuestions", emptyMap())["questions"] as? List<Map<String, Any?>> ?: emptyList())
        .map { SecurityQuestion(it["id"] as String, it["text"] as? String ?: "") }
    override suspend fun updateProfile(changes: Map<String, Any?>) {
        val u = uid() ?: throw BackendException("Please log in again.")
        val allowed = changes.filterKeys { it in setOf("fullName", "area", "landmark") }.toMutableMap()
        (allowed["fullName"] as? String)?.let { if (it.trim().length < 3) throw BackendException("Enter your full name."); allowed["firstName"] = it.trim().substringBefore(" ") }
        db.collection("users").document(u).update(allowed).kept()
    }
    @Suppress("UNCHECKED_CAST")
    override fun notificationPrefs(): Flow<Map<String, Boolean>> = uid()?.let { u ->
        db.collection("users").document(u).live().map { (it.get("notificationPrefs") as? Map<String, Boolean>) ?: emptyMap() }.catch { emit(emptyMap()) }
    } ?: flowOf(emptyMap())
    override suspend fun saveNotificationPrefs(prefs: Map<String, Boolean>) { uid()?.let { db.collection("users").document(it).update("notificationPrefs", prefs).kept() } }
    @Suppress("UNCHECKED_CAST")
    override fun paymentWallets(): Flow<List<String>> = uid()?.let { u ->
        db.collection("users").document(u).live().map { ((it.get("paymentPrefs") as? Map<String, Any?>)?.get("wallets") as? List<String>) ?: emptyList() }.catch { emit(emptyList()) }
    } ?: flowOf(emptyList())
    override suspend fun savePaymentWallets(wallets: List<String>) {
        val clean = wallets.map { selo.Nachipa01.domain.Validation.normaliseMsisdn(it) ?: throw BackendException("$it isn't an Airtel, MTN or Zamtel number.") }.distinct()
        uid()?.let { db.collection("users").document(it).update("paymentPrefs.wallets", clean).kept() }
    }
    override fun supportTickets(): Flow<List<SupportTicket>> = uid()?.let { u ->
        db.collection("supportTickets").whereEqualTo("uid", u).orderBy("updatedAt", Query.Direction.DESCENDING).limit(30).live().map { s -> s.documents.map {
            SupportTicket(it.id, it.getString("reference") ?: "", it.getString("subject") ?: "", it.getString("category") ?: "", it.getString("status") ?: "OPEN",
                it.getString("lastMessage") ?: "", it.getString("lastFrom") == "support", (it.getLong("unreadForUser") ?: 0).toInt(), it.getTimestamp("updatedAt")?.toDate()?.time ?: 0) } }
            .catch { emit(emptyList()) }
    } ?: flowOf(emptyList())
    override fun ticketMessages(id: String): Flow<List<TicketMessage>> {
        runCatching { functions.getHttpsCallable("support_markRead").call(mapOf("ticketId" to id)) }
        return db.collection("supportTickets").document(id).collection("messages").orderBy("at").live().map { s -> s.documents.map {
            TicketMessage(it.id, it.getString("from") == "support", it.getString("text") ?: "", it.getTimestamp("at")?.toDate()?.time ?: System.currentTimeMillis(), it.getString("agent")) } }
            .catch { emit(emptyList()) }
    }
    override suspend fun createTicket(subject: String, category: String, message: String, orderRef: String) =
        call("support_createTicket", mapOf("subject" to subject, "category" to category, "message" to message, "orderRef" to orderRef))["ticketId"] as String
    override suspend fun replyTicket(id: String, text: String) { call("support_reply", mapOf("ticketId" to id, "text" to text)) }

    /* ======================================================== v6.9 growth & safety */
    @Suppress("UNCHECKED_CAST")
    private fun Map<*, *>.toCampaign() = Campaign(this["id"] as String, runCatching { CampaignType.valueOf(this["type"] as String) }.getOrDefault(CampaignType.DISCOUNT),
        this["title"] as? String ?: "", (this["listingIds"] as? List<String>).orEmpty(), (this["discountPct"] as? Number)?.toInt(), (this["bundlePriceNgwee"] as? Number)?.toLong(),
        (this["startsAt"] as? Number)?.toLong() ?: 0, (this["endsAt"] as? Number)?.toLong(), (this["maxUnits"] as? Number)?.toInt(), this["status"] as? String ?: "ACTIVE",
        (this["unitsSold"] as? Number)?.toInt() ?: 0, (this["revenueNgwee"] as? Number)?.toLong() ?: 0, (this["orders"] as? Number)?.toInt() ?: 0,
        this["label"] as? String ?: "", this["live"] == true)
    @Suppress("UNCHECKED_CAST")
    override suspend fun campaigns(): List<Campaign> = (call("campaign_list", emptyMap())["campaigns"] as? List<Map<*, *>>).orEmpty().map { it.toCampaign() }
    override suspend fun saveCampaign(c: CampaignDraft): String = call("campaign_save", mapOf("id" to c.id, "type" to c.type.name, "title" to c.title, "listingIds" to c.listingIds,
        "discountPct" to c.discountPct, "bundlePriceNgwee" to c.bundlePriceNgwee, "startsAt" to c.startsAt, "endsAt" to c.endsAt, "maxUnits" to c.maxUnits))["id"] as String
    override suspend fun setCampaignStatus(id: String, status: String) { call("campaign_setStatus", mapOf("id" to id, "status" to status)) }

    @Suppress("UNCHECKED_CAST")
    override suspend fun generateAd(photo: android.net.Uri, productName: String, priceNgwee: Long, offer: String): AdPack {
        val u = uid() ?: throw BackendException("Please log in again.")
        val path = "adgen/$u/${UUID.randomUUID()}.jpg"
        try { storage.reference.child(path).putPhoto(photo) } catch (e: Exception) { throw BackendException("We couldn't upload the photo. Check your connection and try again.") }
        val r = call("ad_generate", mapOf("photoPath" to path, "productName" to productName, "priceNgwee" to priceNgwee, "offer" to offer))
        fun t(k: String) = r[k] as? String ?: ""
        return AdPack(t("id"), r["storyUrl"] as? String, r["squareUrl"] as? String, t("productName"), t("headline"), t("description"), t("whatsapp"), t("facebook"), t("tiktok"),
            (r["hashtags"] as? List<String>).orEmpty())
    }

    @Suppress("UNCHECKED_CAST")
    override suspend fun performanceReport(month: String?): PerformanceReport {
        val r = call("performance_report", mapOf("month" to month))
        return PerformanceReport(r["month"] as? String ?: "", r["monthLabel"] as? String ?: "", r["role"] as? String ?: "",
            (r["metrics"] as? List<Map<*, *>>).orEmpty().map { ReportMetric(it["key"] as? String ?: "", it["label"] as? String ?: "", (it["value"] as? Number)?.toLong() ?: 0,
                (it["previous"] as? Number)?.toLong() ?: 0, it["unit"] as? String ?: "count") },
            (r["highlights"] as? List<String>).orEmpty(), (r["tips"] as? List<String>).orEmpty(),
            (r["top"] as? List<Map<*, *>>).orEmpty().map { TopProduct(it["title"] as? String ?: "", (it["units"] as? Number)?.toInt() ?: 0, (it["revenueNgwee"] as? Number)?.toLong() ?: 0) },
            (r["breakdowns"] as? List<Map<*, *>>).orEmpty().map { b -> ReportBreakdown(b["title"] as? String ?: "", (b["rows"] as? List<Map<*, *>>).orEmpty().map {
                BreakdownRow(it["label"] as? String ?: "", it["value"] as? String ?: "", it["sub"] as? String) }) },
            r["highlightsTitle"] as? String ?: "Highlights", r["tipsTitle"] as? String ?: "Tips for next month")
    }

    @Suppress("UNCHECKED_CAST")
    private fun Map<*, *>.toSafety() = SafetyStatus(this["emergencyName"] as? String, this["emergencyPhone"] as? String, this["insurance"] == true,
        (this["premiumNgwee"] as? Number)?.toLong() ?: 0, (this["coverNgwee"] as? Number)?.toLong() ?: 0, (this["lessons"] as? List<String>).orEmpty().toSet(),
        (this["evidenceCount"] as? Number)?.toInt() ?: 0, this["openAlertId"] as? String, this["openAlertUrl"] as? String,
        this["coverAvailable"] == true, this["insurerName"] as? String, this["policyNumber"] as? String, this["claimsPhone"] as? String,
        this["claimsEmail"] as? String, this["termsUrl"] as? String, this["benefits"] as? String)
    override suspend fun safetyStatus() = call("rider_safety", emptyMap()).toSafety()
    override suspend fun setRiderInsurance(on: Boolean, acceptedTerms: Boolean) = call("rider_safety", mapOf("insurance" to on, "acceptedTerms" to acceptedTerms)).toSafety()
    override suspend fun completeLesson(id: String) = call("rider_safety", mapOf("lessonDone" to id)).toSafety()
    override suspend fun sendSos(lat: Double, lng: Double, accuracy: Float?, kind: String, note: String): SosResult {
        val r = call("rider_sos", mapOf("lat" to lat, "lng" to lng, "accuracy" to accuracy, "kind" to kind, "note" to note))
        return SosResult(r["alertId"] as String, r["shareUrl"] as? String ?: "", r["mapsUrl"] as? String ?: "", r["contactNotified"] == true, r["hasContact"] == true, r["contactName"] as? String)
    }
    override suspend fun closeSos(alertId: String, safe: Boolean) { call("rider_sosUpdate", mapOf("alertId" to alertId, "status" to if (safe) "SAFE" else "CLOSED")) }
    override suspend fun riderIdCard(): RiderIdCard {
        val r = call("rider_idCard", emptyMap())
        fun t(k: String) = r[k] as? String ?: ""
        return RiderIdCard(t("code"), t("verifyUrl"), t("name"), r["photoUrl"] as? String, t("plate"), t("vehicle"), r["verified"] == true, t("status"), t("memberSince"))
    }
    override suspend fun addDeliveryEvidence(kind: String, id: String, photo: android.net.Uri, stage: String, lat: Double?, lng: Double?): Int {
        val u = uid() ?: throw BackendException("Please log in again.")
        val path = "evidence/$u/${kind}_${id}_${stage}_${System.currentTimeMillis()}.jpg"
        try { storage.reference.child(path).putPhoto(photo) } catch (e: Exception) { throw BackendException("We couldn't upload the photo. Check your connection and try again.") }
        return (call("delivery_addEvidence", mapOf("kind" to kind, "id" to id, "path" to path, "stage" to stage, "lat" to lat, "lng" to lng))["count"] as? Number)?.toInt() ?: 1
    }

    /* ======================================================== Guardian */
    @Suppress("UNCHECKED_CAST")
    override suspend fun guardianStatus(): GuardianStatus {
        val r = call("guardian_status", emptyMap())
        fun n(v: Any?) = (v as? Number)?.toInt() ?: 0
        val o = r["openIncident"] as? Map<*, *>
        return GuardianStatus(r["on"] == true, r["tripsOn"] == true,
            (r["contacts"] as? List<Map<*, *>>).orEmpty().map { GuardianContact(it["id"] as? String ?: "", it["name"] as? String ?: "", it["relation"] as? String ?: "other",
                it["phone"] as? String ?: "", it["status"] as? String ?: "pending", it["verified"] == true, it["imported"] == true) },
            (r["maxContacts"] as? Number)?.toInt() ?: 3, r["silentSos"] == true, r["hasDistressPin"] == true,
            o?.let { GuardianIncident(it["id"] as? String ?: "", it["kind"] as? String ?: "sos", it["state"] as? String ?: "open", it["shareUrl"] as? String ?: "", n(it["contactsNotified"]), it["mapsUrl"] as? String ?: "") },
            (r["emergencyNumbers"] as? List<Map<*, *>>).orEmpty().map { EmergencyNumber(it["label"] as? String ?: "", it["number"] as? String ?: "") })
    }
    override suspend fun guardianAddContact(name: String, phone: String, relation: String) =
        call("guardian_contactAdd", mapOf("name" to name, "phone" to phone, "relation" to relation))["contactId"] as String
    override suspend fun guardianResendCode(contactId: String) { call("guardian_contactResend", mapOf("contactId" to contactId)) }
    override suspend fun guardianVerifyContact(contactId: String, code: String): ContactVerifyResult {
        val r = call("guardian_contactVerify", mapOf("contactId" to contactId, "code" to code))
        return ContactVerifyResult(r["status"] == "verified", (r["attemptsLeft"] as? Number)?.toInt())
    }
    override suspend fun guardianRemoveContact(contactId: String) { call("guardian_contactRemove", mapOf("contactId" to contactId)) }
    override suspend fun guardianSettings(silentSos: Boolean?, currentPin: String?, distressPin: String?, clearDistressPin: Boolean): Pair<Boolean, Boolean> {
        val r = call("guardian_settings", buildMap {
            silentSos?.let { put("silentSos", it) }; currentPin?.let { put("currentPin", it) }; distressPin?.let { put("distressPin", it) }
            if (clearDistressPin) put("clearDistressPin", true) })
        return (r["silentSos"] == true) to (r["hasDistressPin"] == true)
    }
    override suspend fun guardianSos(lat: Double?, lng: Double?, accuracy: Float?, kind: String, silent: Boolean, tripId: String?, note: String): GuardianSosResult? {
        val r = call("guardian_sos", mapOf("lat" to lat, "lng" to lng, "accuracy" to accuracy, "kind" to kind, "silent" to silent, "tripId" to tripId, "note" to note))
        val id = r["incidentId"] as? String ?: return null
        return GuardianSosResult(id, r["shareUrl"] as? String ?: "", (r["contactsNotified"] as? Number)?.toInt() ?: 0, (r["contactsVerified"] as? Number)?.toInt() ?: 0, r["kind"] as? String ?: kind, r["mapsUrl"] as? String ?: "")
    }
    override suspend fun guardianUpdate(incidentId: String, lat: Double?, lng: Double?, accuracy: Float?, safe: Boolean) {
        call("guardian_sosUpdate", if (safe) mapOf("incidentId" to incidentId, "safe" to true) else mapOf("incidentId" to incidentId, "lat" to lat, "lng" to lng, "accuracy" to accuracy))
    }
    override suspend fun guardianPing(lat: Double, lng: Double, accuracy: Float?) { runCatching { call("guardian_ping", mapOf("lat" to lat, "lng" to lng, "accuracy" to accuracy)) } }

    /* ======================================================== Passenger trips */
    private fun Place.toTripPlace() = mapOf("lat" to lat, "lng" to lng, "label" to label.ifBlank { address })
    private fun Map<*, *>.num(k: String) = (this[k] as? Number)
    private fun Map<*, *>.toTripPlace() = TripPlace(this["label"] as? String ?: "", num("lat")?.toDouble() ?: 0.0, num("lng")?.toDouble() ?: 0.0)
    @Suppress("UNCHECKED_CAST")
    override suspend fun tripQuote(pickup: Place, dropoff: Place, seats: Int, stops: List<Place>): TripQuote {
        val r = call("trip_quote", mapOf("pickup" to pickup.toTripPlace(), "dropoff" to dropoff.toTripPlace(), "seats" to seats, "stops" to stops.map { it.toTripPlace() }))
        val b = r["booking"] as? Map<*, *>
        val booking = if (b == null) BookingOptions() else BookingOptions(b["offers"] == true, b.num("offerMinPct")?.toInt() ?: 80, b.num("offerMaxPct")?.toInt() ?: 150,
            b["scheduled"] == true, b.num("scheduleMinLeadMin")?.toInt() ?: 30, b.num("scheduleMaxDays")?.toInt() ?: 7, b["bookForOther"] == true, b.num("maxStops")?.toInt() ?: 0,
            b["corporate"] == true, b["carpool"] == true,
            (b["preferences"] as? List<Map<*, *>>).orEmpty().map { RidePreference(it["id"] as String, it["label"] as? String ?: "") },
            (b["accounts"] as? List<Map<*, *>>).orEmpty().map { RideAccount(it["orgId"] as String, it["name"] as? String ?: "", it["requireReference"] == true) })
        return TripQuote(r.num("distanceKm")?.toDouble() ?: 0.0, r.num("etaMin")?.toInt() ?: 0, r["approximate"] == true, r["currency"] as? String ?: "ZMW",
            (r["options"] as? List<Map<*, *>>).orEmpty().map { TripOption(it["categoryId"] as String, it["label"] as? String ?: "", it.num("seats")?.toInt() ?: 1, it.num("fareNgwee")?.toLong() ?: 0,
                it["hint"] as? String ?: "", it.num("platformFeeNgwee")?.toLong() ?: 0, it.num("pickupEtaMin")?.toInt(), it.num("driversAvailable")?.toInt(),
                it["vehicle"] as? String ?: (it["categoryId"] as String).substringAfter('.', ""), it["tier"] as? String ?: (it["categoryId"] as String).substringBefore('.'),
                it["vehicleHint"] as? String ?: "", it.num("pickupKm")?.toDouble()) }, booking, r["noDriversNote"] as? String,
            (r["path"] as? List<*>).orEmpty().mapNotNull { it as? Map<*, *> }.map { TripPlace("", it.num("lat")?.toDouble() ?: 0.0, it.num("lng")?.toDouble() ?: 0.0) },
            nearbyOf(r["nearbyDrivers"]))
    }
    private fun nearbyOf(v: Any?) = (v as? List<*>).orEmpty().mapNotNull { it as? Map<*, *> }.map {
        NearbyDriver(it.num("lat")?.toDouble() ?: 0.0, it.num("lng")?.toDouble() ?: 0.0, it.num("distanceKm")?.toDouble() ?: 0.0, it.num("etaMin")?.toInt() ?: 0, it["vehicle"] as? String, false) }
    override suspend fun rideNearby(pickup: Place): RideNearby? {
        val r = call("ride_nearby", mapOf("pickup" to pickup.toTripPlace()))
        val p = r["pickup"] as? Map<*, *> ?: return null
        return RideNearby(pickup.copy(lat = p.num("lat")?.toDouble() ?: pickup.lat, lng = p.num("lng")?.toDouble() ?: pickup.lng, cityId = p["cityId"] as? String ?: pickup.cityId),
            r.num("radiusKm")?.toDouble() ?: 8.0, r.num("available")?.toInt() ?: 0, r.num("nearestEtaMin")?.toInt(), nearbyOf(r["drivers"]), r["bookForOther"] == true)
    }
    override suspend fun rideAvailability(lat: Double?, lng: Double?): RideAvailability {
        val r = call("ride_availability", if (lat != null && lng != null) mapOf("lat" to lat, "lng" to lng) else emptyMap())
        val a = r["area"] as? Map<*, *>
        return RideAvailability(r["visible"] == true, r["hereOn"] == true, a?.get("label") as? String ?: "this area", r["asked"] == true, r["message"] as? String, r["carpool"] == true)
    }
    override suspend fun rideDemand(lat: Double?, lng: Double?): String {
        val r = call("ride_demand", (if (lat != null && lng != null) mapOf("lat" to lat, "lng" to lng) else emptyMap<String, Any>()) + mapOf("source" to "app"))
        return r["message"] as? String ?: "Thanks. We've noted that you want rides here."
    }
    override suspend fun tripRequest(pickup: Place, dropoff: Place, seats: Int, categoryId: String, expectedFareNgwee: Long, walletMsisdn: String, shareWithContacts: Boolean, note: String,
                                     extras: TripExtras): String {
        val x = mutableMapOf<String, Any?>("pickup" to pickup.toTripPlace(), "dropoff" to dropoff.toTripPlace(), "seats" to seats, "categoryId" to categoryId,
            "expectedFareNgwee" to expectedFareNgwee, "walletMsisdn" to walletMsisdn.ifBlank { null }, "shareWithContacts" to shareWithContacts, "note" to note, "mode" to extras.mode)
        if (!extras.forOtherMsisdn.isNullOrBlank()) { x["forOther"] = mapOf("name" to extras.forOtherName, "msisdn" to extras.forOtherMsisdn); x["payer"] = extras.payer }
        extras.scheduledForMs?.let { x["scheduledForMs"] = it }
        extras.proposedFareNgwee?.let { x["proposedFareNgwee"] = it }
        if (extras.preferences.isNotEmpty()) x["preferences"] = extras.preferences
        if (extras.stops.isNotEmpty()) x["stops"] = extras.stops.map { it.toTripPlace() }
        extras.orgId?.let { x["orgId"] = it; x["businessRef"] = extras.businessRef ?: "" }
        return call("trip_request", x)["tripId"] as String
    }
    @Suppress("UNCHECKED_CAST")
    override suspend fun tripOffers(tripId: String): DriverBids {
        val r = call("trip_offers", mapOf("tripId" to tripId))
        return DriverBids((r["offers"] as? List<Map<*, *>>).orEmpty().map { DriverBid(it["riderUid"] as String, it["name"] as? String ?: "Driver", it["plate"] as? String, it["vehicle"] as? String,
            it["photoUrl"] as? String, it.num("reliabilityScore")?.toInt() ?: 80, it.num("completedTrips")?.toInt() ?: 0, it.num("etaMin")?.toInt(), it.num("fareNgwee")?.toLong() ?: 0,
            it.num("expiresAtMs")?.toLong() ?: 0) }, r.num("standardFareNgwee")?.toLong() ?: 0, r["currency"] as? String ?: "ZMW")
    }
    override suspend fun tripChooseOffer(tripId: String, riderUid: String) { call("trip_chooseOffer", mapOf("tripId" to tripId, "riderUid" to riderUid)) }
    override suspend fun riderTripBid(tripId: String, fareNgwee: Long?) { call("rider_tripBid", mapOf("tripId" to tripId, "fareNgwee" to fareNgwee)) }
    private fun Map<*, *>.place2() = TripPlace(this["label"] as? String ?: "", num("lat")?.toDouble() ?: 0.0, num("lng")?.toDouble() ?: 0.0)
    @Suppress("UNCHECKED_CAST")
    override suspend fun carpoolSearch(pickup: Place, dropoff: Place, seats: Int) =
        (call("carpool_search", mapOf("pickup" to pickup.toTripPlace(), "dropoff" to dropoff.toTripPlace(), "seats" to seats))["journeys"] as? List<Map<*, *>>).orEmpty().map {
            CarpoolHit(it["journeyId"] as String, it["driverName"] as? String ?: "Driver", it["vehicle"] as? String, it["plate"] as? String, it["origin"] as? String ?: "",
                it["destination"] as? String ?: "", it.num("departAtMs")?.toLong() ?: 0, it.num("seatsLeft")?.toInt() ?: 0, it.num("pricePerSeatNgwee")?.toLong() ?: 0,
                it.num("fareNgwee")?.toLong() ?: 0, it["currency"] as? String ?: "ZMW", it.num("detourKm")?.toDouble() ?: 0.0, it.num("reliabilityScore")?.toInt() ?: 80) }
    override suspend fun carpoolBook(journeyId: String, seats: Int, pickup: Place, dropoff: Place) =
        call("carpool_book", mapOf("journeyId" to journeyId, "seats" to seats, "pickup" to pickup.toTripPlace(), "dropoff" to dropoff.toTripPlace()))["seatId"] as String
    override suspend fun carpoolSeat(seatId: String): CarpoolSeat {
        val r = call("carpool_get", mapOf("seatId" to seatId))
        val d = r["driver"] as? Map<*, *> ?: emptyMap<String, Any?>(); val j = r["journey"] as? Map<*, *> ?: emptyMap<String, Any?>()
        return CarpoolSeat(seatId, r["status"] as? String ?: "", r.num("seats")?.toInt() ?: 1, (r["pickup"] as? Map<*, *>)?.place2() ?: TripPlace("", 0.0, 0.0),
            (r["dropoff"] as? Map<*, *>)?.place2() ?: TripPlace("", 0.0, 0.0), r.num("fareNgwee")?.toLong() ?: 0, r["currency"] as? String ?: "ZMW", r.num("departAtMs")?.toLong() ?: 0,
            r.num("holdUntilMs")?.toLong(), r.num("payDueByMs")?.toLong(), r["paymentStatus"] as? String, r["paymentFailure"] as? String, r["escrowStatus"] as? String,
            r["boardingPin"] as? String, r["canPay"] == true, r["canCancel"] == true, r["canConfirm"] == true,
            TripDriver(d["name"] as? String ?: "Driver", d["plate"] as? String, d["vehicle"] as? String, null, d["riderCode"] as? String, d["msisdn"] as? String, false,
                d.num("lat")?.toDouble(), d.num("lng")?.toDouble()), j["origin"] as? String ?: "", j["destination"] as? String ?: "", j["status"] as? String ?: "")
    }
    override suspend fun carpoolCancelSeat(seatId: String) { call("carpool_cancelSeat", mapOf("seatId" to seatId)) }
    override suspend fun carpoolPay(seatId: String, walletMsisdn: String) { call("carpool_pay", mapOf("seatId" to seatId, "walletMsisdn" to walletMsisdn)) }
    override suspend fun carpoolConfirm(seatId: String) { call("carpool_confirm", mapOf("seatId" to seatId)) }
    override suspend fun carpoolReportIssue(seatId: String, text: String) { call("carpool_reportIssue", mapOf("seatId" to seatId, "text" to text)) }
    @Suppress("UNCHECKED_CAST")
    override suspend fun carpoolMine(): CarpoolMine {
        val r = call("carpool_mine", emptyMap())
        return CarpoolMine((r["seats"] as? List<Map<*, *>>).orEmpty().map { CarpoolRow(it["seatId"] as String, it["status"] as? String ?: "", it["pickup"] as? String ?: "",
                it["dropoff"] as? String ?: "", it.num("departAtMs")?.toLong() ?: 0, it.num("fareNgwee")?.toLong() ?: 0, it["currency"] as? String ?: "ZMW") },
            (r["journeys"] as? List<Map<*, *>>).orEmpty().map { CarpoolRow(it["journeyId"] as String, it["status"] as? String ?: "", it["origin"] as? String ?: "",
                it["destination"] as? String ?: "", it.num("departAtMs")?.toLong() ?: 0, it.num("pricePerSeatNgwee")?.toLong() ?: 0, it["currency"] as? String ?: "ZMW",
                it.num("seatsLeft")?.toInt(), it.num("seatsTotal")?.toInt()) })
    }
    override suspend fun carpoolPriceCap(origin: Place, destination: Place): CarpoolPriceCap {
        val r = call("carpool_priceCap", mapOf("origin" to origin.toTripPlace(), "destination" to destination.toTripPlace()))
        return CarpoolPriceCap(r.num("distanceKm")?.toDouble() ?: 0.0, r.num("maxPriceNgwee")?.toLong() ?: 0, r["currency"] as? String ?: "ZMW", r.num("maxSeats")?.toInt() ?: 0, r["problem"] as? String)
    }
    override suspend fun carpoolPublish(origin: Place, destination: Place, departAtMs: Long, seats: Int, pricePerSeatNgwee: Long) =
        call("carpool_publish", mapOf("origin" to origin.toTripPlace(), "destination" to destination.toTripPlace(), "departAtMs" to departAtMs, "seats" to seats,
            "pricePerSeatNgwee" to pricePerSeatNgwee))["journeyId"] as String
    @Suppress("UNCHECKED_CAST")
    override suspend fun carpoolJourney(journeyId: String): CarpoolJourney {
        val r = call("carpool_get", mapOf("journeyId" to journeyId))
        return CarpoolJourney(journeyId, r["status"] as? String ?: "", (r["origin"] as? Map<*, *>)?.place2() ?: TripPlace("", 0.0, 0.0),
            (r["destination"] as? Map<*, *>)?.place2() ?: TripPlace("", 0.0, 0.0), r.num("departAtMs")?.toLong() ?: 0, r.num("seatsTotal")?.toInt() ?: 0, r.num("seatsLeft")?.toInt() ?: 0,
            r.num("pricePerSeatNgwee")?.toLong() ?: 0, r["currency"] as? String ?: "ZMW", r.num("distanceKm")?.toDouble() ?: 0.0,
            (r["bookings"] as? List<Map<*, *>>).orEmpty().map { CarpoolBooking(it["seatId"] as String, it["status"] as? String ?: "", it.num("seats")?.toInt() ?: 1,
                it["passengerName"] as? String ?: "Passenger", it["passengerMsisdn"] as? String, (it["pickup"] as? Map<*, *>)?.place2() ?: TripPlace("", 0.0, 0.0),
                (it["dropoff"] as? Map<*, *>)?.place2() ?: TripPlace("", 0.0, 0.0), it.num("fareNgwee")?.toLong() ?: 0, it.num("driverEarningsNgwee")?.toLong() ?: 0,
                it.num("holdUntilMs")?.toLong(), it["paid"] == true, it["released"] == true) })
    }
    override suspend fun carpoolDriver(action: String, args: Map<String, Any?>): Map<String, Any?> {
        require(action in setOf("respond", "arrived", "verifyPin", "board", "noShow", "drop", "cancelJourney", "completeJourney"))
        @Suppress("UNCHECKED_CAST") return call("carpool_$action", args) as Map<String, Any?>
    }
    override suspend fun tripRetryPayment(tripId: String, walletMsisdn: String) { call("trip_retryPayment", mapOf("tripId" to tripId, "walletMsisdn" to walletMsisdn)) }
    @Suppress("UNCHECKED_CAST")
    override suspend fun riderOperatorProfile(set: Map<String, Any?>?): OperatorProfile {
        val r = call("rider_operatorProfile", if (set != null) mapOf("set" to set) else emptyMap())
        val o = r["operator"] as? Map<*, *>; val n = r["nextExpiry"] as? Map<*, *>; val rel = r["reliability"] as? Map<*, *>
        return OperatorProfile(r["operatorType"] as? String, r["operatorLabel"] as? String, r["vehicle"] as? String,
            (r["services"] as? List<Map<*, *>>).orEmpty().map { ServiceApproval(it["service"] as String, it["label"] as? String ?: "", it["status"] as? String ?: "NOT_REQUESTED",
                it["reason"] as? String, it["problem"] as? String) },
            o?.get("licenceClass") as? String, o?.num("licenceExpiryMs")?.toLong(), o?.num("insuranceExpiryMs")?.toLong(), o?.num("roadworthyExpiryMs")?.toLong(),
            n?.get("doc") as? String, n?.num("days")?.toInt(), r["operatorPending"] != null, rel?.num("score")?.toInt() ?: 80, rel?.num("restrictedUntilMs")?.toLong(),
            (r["vehicleFeatures"] as? List<*>).orEmpty().mapNotNull { it as? String },
            (r["featureOptions"] as? List<Map<*, *>>).orEmpty().map { RidePreference(it["id"] as String, it["label"] as? String ?: "") })
    }
    override suspend fun tripPay(tripId: String, walletMsisdn: String) { call("trip_pay", mapOf("tripId" to tripId, "walletMsisdn" to walletMsisdn)) }
    override suspend fun tripGet(tripId: String): TripDetail {
        val r = call("trip_get", mapOf("tripId" to tripId))
        val p = r["passenger"] as? Map<*, *>
        val d = (r["driver"] as? Map<*, *>)?.let { TripDriver(it["name"] as? String ?: "Driver", it["plate"] as? String, it["vehicle"] as? String, it["photoUrl"] as? String,
            it["riderCode"] as? String, it["msisdn"] as? String, it["verifiedByPassenger"] == true, it.num("lat")?.toDouble(), it.num("lng")?.toDouble()) }
        return TripDetail(r["id"] as? String ?: tripId, r["status"] as? String ?: "", (r["pickup"] as? Map<*, *>)?.toTripPlace() ?: TripPlace("", 0.0, 0.0),
            (r["dropoff"] as? Map<*, *>)?.toTripPlace() ?: TripPlace("", 0.0, 0.0), r.num("seats")?.toInt() ?: 1, r.num("distanceKm")?.toDouble() ?: 0.0, r.num("etaMin")?.toInt() ?: 0,
            r["vehicleLabel"] as? String ?: "", r["currency"] as? String ?: "ZMW", r.num("fareNgwee")?.toLong(), r.num("driverEarningsNgwee")?.toLong(),
            r["paymentStatus"] as? String, r["paymentFailure"] as? String, p?.get("name") as? String, p?.get("msisdn") as? String, d,
            r["boardingPin"] as? String, r["shareUrl"] as? String, r["shareWithContacts"] == true, r["overdue"] == true, r["canConfirm"] == true,
            r["payAt"] as? String ?: "REQUEST", r.num("payDueByMs")?.toLong(), r["canPay"] == true, r["paymentConfirmed"] == true, r["walletMsisdn"] as? String, r["canCancel"] == true,
            r["mode"] as? String ?: "AUTO", r.num("standardFareNgwee")?.toLong(), r.num("proposedFareNgwee")?.toLong(), r["travellerName"] as? String,
            (r["bookedFor"] as? Map<*, *>)?.get("msisdn") as? String, r["payer"] as? String ?: "BOOKER", r.num("scheduledForMs")?.toLong(),
            (r["stops"] as? List<*>).orEmpty().mapNotNull { (it as? Map<*, *>)?.toTripPlace() }, (r["preferences"] as? List<*>).orEmpty().mapNotNull { it as? String },
            r["orgName"] as? String, r["businessRef"] as? String)
    }
    @Suppress("UNCHECKED_CAST")
    override suspend fun tripMine(): List<TripRow> = (call("trip_mine", emptyMap())["trips"] as? List<Map<*, *>>).orEmpty().map {
        TripRow(it["id"] as String, it["as"] as? String ?: "passenger", it["status"] as? String ?: "", it["pickup"] as? String ?: "", it["dropoff"] as? String ?: "",
            it["vehicleLabel"] as? String ?: "", it["currency"] as? String ?: "ZMW", it.num("amountNgwee")?.toLong() ?: 0, it.num("createdAtMs")?.toLong(),
            it.num("scheduledForMs")?.toLong(), it["travellerName"] as? String, it["orgName"] as? String) }
    override suspend fun tripVerifyDriver(tripId: String, code: String) = call("trip_verifyDriver", mapOf("tripId" to tripId, "code" to code))["match"] == true
    override suspend fun tripCancel(tripId: String, reason: String) { call("trip_cancel", mapOf("tripId" to tripId, "reason" to reason)) }
    override suspend fun tripConfirmArrival(tripId: String) { call("trip_confirmArrival", mapOf("tripId" to tripId)) }
    override suspend fun tripReportIssue(tripId: String, text: String) { call("trip_reportIssue", mapOf("tripId" to tripId, "text" to text)) }
    override suspend fun tripCheckInOk(tripId: String) { call("trip_checkInOk", mapOf("tripId" to tripId)) }
    override suspend fun tripNearbyDrivers(tripId: String): NearbyDrivers? {
        val r = call("trip_nearbyDrivers", mapOf("tripId" to tripId))
        val p = r["pickup"] as? Map<*, *>
        return NearbyDrivers(p?.num("lat")?.toDouble() ?: 0.0, p?.num("lng")?.toDouble() ?: 0.0, r.num("radiusKm")?.toDouble() ?: 8.0, r.num("available")?.toInt() ?: 0,
            r.num("offered")?.toInt() ?: 0, (r["drivers"] as? List<*>).orEmpty().mapNotNull { it as? Map<*, *> }.map {
                NearbyDriver(it.num("lat")?.toDouble() ?: 0.0, it.num("lng")?.toDouble() ?: 0.0, it.num("distanceKm")?.toDouble() ?: 0.0, it.num("etaMin")?.toInt() ?: 0,
                    it["vehicle"] as? String, it["offered"] == true) })
    }
    override suspend fun tripRoute(tripId: String): TripRoute? {
        val r = call("trip_route", mapOf("tripId" to tripId))
        return TripRoute(r["leg"] as? String, (r["path"] as? List<*>).orEmpty().mapNotNull { it as? Map<*, *> }.map { TripPlace("", it.num("lat")?.toDouble() ?: 0.0, it.num("lng")?.toDouble() ?: 0.0) },
            r.num("distanceM")?.toInt() ?: 0, r.num("durationS")?.toInt() ?: 0)
    }
    @Suppress("UNCHECKED_CAST")
    override suspend fun blueTick(): BlueTickInfo {
        val r = call("badge_get", emptyMap())
        val t = r["tick"] as? Map<String, Any?> ?: emptyMap()
        val a = r["application"] as? Map<String, Any?>
        return BlueTickInfo(r["open"] == true, r["feeText"] as? String, (r["validityDays"] as? Number)?.toInt() ?: 365, r["reviewText"] as? String ?: "1 to 7 days",
            r["nonRefundable"] as? String ?: "", t["on"] == true, t["state"] as? String ?: "NONE", (t["untilMs"] as? Number)?.toLong(), (t["daysLeft"] as? Number)?.toInt() ?: 0,
            t["legacy"] == true, r["canEdit"] == true, r["whyNot"] as? String, (r["benefits"] as? List<String>).orEmpty(),
            a?.let { x -> BlueTickApplication(x["status"] as? String ?: "DRAFT", x["statusLabel"] as? String ?: "", (x["cycle"] as? Number)?.toInt() ?: 1, x["entity"] as? String,
                x["legalName"] as? String ?: "", x["tradingName"] as? String ?: "", x["idType"] as? String ?: "NRC", x["idNumberMasked"] as? String, x["tpin"] as? String ?: "",
                x["registrationNumber"] as? String ?: "", x["physicalAddress"] as? String ?: "", x["town"] as? String ?: "", x["email"] as? String ?: "",
                (x["directors"] as? List<Map<String, Any?>>).orEmpty().map { (it["name"] as? String ?: "") to (it["hasId"] == true) }, x["licenceNotApplicable"] == true,
                x["licenceType"] as? String ?: "", (x["docs"] as? Map<String, Any?>).orEmpty().mapValues { it.value == true }, x["reason"] as? String, x["paid"] == true,
                x["paymentFailure"] as? String, (x["reviewDueByMs"] as? Number)?.toLong(), (x["missing"] as? List<String>).orEmpty()) })
    }
    @Suppress("UNCHECKED_CAST")
    override suspend fun blueTickSave(d: BlueTickDraft, onProgress: (String) -> Unit): List<String> {
        val uid = uid() ?: throw BackendException("Please log in again.")
        suspend fun up(key: String, uri: android.net.Uri): String { val ref = storage.reference.child("kyc/$uid/bluetick-$key-${UUID.randomUUID()}.jpg"); ref.putPhoto(uri); return ref.path }
        if (d.docs.isNotEmpty() || d.directors?.any { it.third != null } == true) onProgress("Uploading documents")
        val docs = d.docs.mapValues { (k, u) -> up(k, u) }
        val dirs = d.directors?.mapIndexed { i, (name, id, uri) -> mapOf("name" to name, "idNumber" to id.ifBlank { null }, "idDoc" to uri?.let { up("director$i", it) }) }
        onProgress("Saving")
        val r = call("badge_save", buildMap {
            d.entity?.let { put("entity", it) }; d.legalName?.let { put("legalName", it) }; d.tradingName?.let { put("tradingName", it) }
            d.idType?.let { put("idType", it) }; d.idNumber?.takeIf { it.isNotBlank() }?.let { put("idNumber", it) }; d.tpin?.let { put("tpin", it) }
            d.registrationNumber?.let { put("registrationNumber", it) }; d.physicalAddress?.let { put("physicalAddress", it) }; d.town?.let { put("town", it) }
            d.email?.let { put("email", it) }; d.licenceNotApplicable?.let { put("licenceNotApplicable", it) }; d.licenceType?.let { put("licenceType", it) }
            if (docs.isNotEmpty()) put("docs", docs); dirs?.let { put("directors", it) }
        })
        return (r["missing"] as? List<String>).orEmpty()
    }
    override suspend fun blueTickSubmit(msisdn: String?, acceptNonRefundable: Boolean): String =
        call("badge_submit", mapOf("msisdn" to msisdn, "acceptNonRefundable" to acceptNonRefundable))["message"] as? String ?: "Submitted."

    override suspend fun tripShareContacts(tripId: String): Boolean { val r = call("trip_shareContacts", mapOf("tripId" to tripId)); return r["atStart"] != true }
    @Suppress("UNCHECKED_CAST")
    override suspend fun riderTripOffers(): TripOffers {
        val r = call("rider_tripOffers", emptyMap())
        return TripOffers((r["offers"] as? List<Map<*, *>>).orEmpty().map { TripOffer(it["id"] as String, it["pickup"] as? String ?: "", it["dropoff"] as? String ?: "",
            it.num("distanceKm")?.toDouble() ?: 0.0, it.num("seats")?.toInt() ?: 1, it["vehicleLabel"] as? String ?: "", it["currency"] as? String ?: "ZMW",
            it.num("driverEarningsNgwee")?.toLong() ?: 0, it["mode"] as? String ?: "AUTO", it.num("standardFareNgwee")?.toLong(), it.num("proposedFareNgwee")?.toLong(),
            it.num("myOfferNgwee")?.toLong(), (it["stops"] as? List<*>).orEmpty().mapNotNull { s -> s as? String }, (it["preferences"] as? List<*>).orEmpty().mapNotNull { s -> s as? String },
            it.num("scheduledForMs")?.toLong()) }, r["activeTripId"] as? String)
    }
    override suspend fun riderAcceptTrip(tripId: String) { call("rider_acceptTrip", mapOf("tripId" to tripId)) }
    override suspend fun riderDeclineTrip(tripId: String) { call("rider_declineTrip", mapOf("tripId" to tripId)) }
    override suspend fun riderWithdrawTrip(tripId: String, reason: String) { call("rider_withdrawTrip", mapOf("tripId" to tripId, "reason" to reason)) }
    override suspend fun riderTripArrived(tripId: String, lat: Double?, lng: Double?) { call("rider_tripArrived", mapOf("tripId" to tripId, "lat" to lat, "lng" to lng)) }
    override suspend fun riderTripStart(tripId: String, pin: String) = call("rider_tripStart", mapOf("tripId" to tripId, "pin" to pin))["status"] as? String ?: "IN_PROGRESS"
    override suspend fun riderTripEnd(tripId: String, lat: Double?, lng: Double?) = call("rider_tripEnd", mapOf("tripId" to tripId, "lat" to lat, "lng" to lng))["status"] as? String ?: "COMPLETED"
}
