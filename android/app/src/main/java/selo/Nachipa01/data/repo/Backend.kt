package selo.Nachipa01.data.repo

import android.net.Uri
import kotlinx.coroutines.flow.Flow
import selo.Nachipa01.data.model.*

data class QuestionAnswer(val questionId: String, val answer: String)

data class RegistrationRequest(
    val role: Role,
    val msisdn: String,
    val pin: String,
    val questions: List<QuestionAnswer>,
    /** Role-specific profile fields (names, store, hub, vehicle, schedule, categories...). */
    val profile: Map<String, Any?>,
    val payoutWallet: String?,
    val referralCode: String?,
    val kycDocs: Map<String, Uri>,
    val acceptedTermsVersion: String = "2026-11",
    /** Proof that the number received the sign-up SMS code (auth_verifyOtp). */
    val otpToken: String? = null,
    /** Sellers/agents: an application already waiting for its registration fee (resume instead of submitting again). */
    val pendingRegId: String? = null, val retryPayment: Boolean = false, val feeWallet: String? = null,
)

data class AiDraft(
    val title: String, val description: String, val priceNgwee: Long, val priceLowNgwee: Long,
    val priceHighNgwee: Long, val category: String, val tags: List<String>, val mediaPaths: List<String>,
    val stock: Int = 1, val comparables: Int = 0,
    val condition: String = "Good", val priceScope: String = "", val aiUsed: Boolean = true,
)

data class CheckoutRequest(val items: List<OrderItem>, val sellerUid: String, val dropoff: String, val walletMsisdn: String, val distanceKm: Double, val sellerName: String = "",
    /** v6.4: the confirmed delivery point; the server recomputes the road distance and fee from it. */
    val dropoffPlace: Place? = null,
    /** Text me when the rider picks up my order (K1.50, or free with an SMS coupon). */
    val pickupSms: Boolean = false, val smsCouponCode: String? = null,
    /** WhatsApp "Buy now" share this order came from (credited to the seller/agent who shared it). */
    val shareId: String? = null,
    /** Pay part (up to the configured share) with Growth Rewards credits; the server works out the amount. */
    val useGrowthCredits: Boolean = false,
    /** Restaurant orders: "delivery" or "collection", and a note for the kitchen. */
    val fulfilment: String = "delivery", val instructions: String? = null,
    /** Vehicle chosen at checkout (null = smallest suitable) and the delivery price the buyer saw; the server refuses a stale price. */
    val vehicleCategory: String? = null, val expectedDeliveryNgwee: Long? = null,
    /** Delivery promotion code the buyer applied at checkout; the server checks it again. */
    val promoCode: String? = null,
    /** A car or property handed over in person: no delivery address is sent. */
    val handover: String? = null)


/** Everything the screens need. FirebaseBackend talks to project Mabala; DemoBackend serves sample data. */
interface Backend {
    val isDemo: Boolean
    /** Growth Network (growth_* callables). The server does every calculation; demo mode shows sample data. */
    suspend fun growth(name: String, data: Map<String, Any?> = emptyMap()): Map<*, *> = DemoGrowth.answer(name)
    /** Large orders and handovers (order_api): pay, cancel, extend, startHandover, newCode, code, release. */
    suspend fun orderAction(action: String, orderId: String, data: Map<String, Any?> = emptyMap()): Map<*, *>
    /** Seller–agent agency (agency_* callables): agreements, the agent's My Sales & Transactions, the seller's agent-attributed sales. */
    suspend fun agency(name: String, data: Map<String, Any?> = emptyMap()): Map<*, *> = DemoAgency.answer(name, data)
    /** Motion Studio (motion_* callables): animated ads from a listing's media. Demo mode shows the catalogue and a sample. */
    suspend fun motion(name: String, data: Map<String, Any?> = emptyMap()): Map<*, *> = DemoGrowth.motion(name)
    /** Automotive marketplace (auto_* callables): dealers, cars, offers, installments, escrow handover. Demo mode shows samples. */
    suspend fun auto(name: String, data: Map<String, Any?> = emptyMap()): Map<*, *> = DemoAuto.answer(name, data)
    /** Ad Studio (ads_api in europe-west1): fashion colour/size previews and Motion Studio choices. Demo mode answers with samples. */
    suspend fun ads(name: String, data: Map<String, Any?> = emptyMap()): Map<*, *> = DemoAds.answer(name, data)
    /** Real estate (re_* callables). Demo mode answers with sample data; nothing is sent. */
    suspend fun property(name: String, data: Map<String, Any?> = emptyMap()): Map<*, *> = DemoProperty.answer(name, data)
    /** Cars & Property discovery feed (market_feed, market_event, market_profile). */
    suspend fun market(name: String, data: Map<String, Any?> = emptyMap()): Map<*, *> = DemoMarket.answer(name, data)
    /** A private document (dealer verification → kyc/, dispute evidence → incidents/); returns the storage path. */
    suspend fun uploadPrivate(folder: String, uri: android.net.Uri): String = "demo/$folder/${System.currentTimeMillis()}.jpg"
    /** Countries open for sign-up (public_signupCountries). Zambia only until the server says otherwise. */
    suspend fun signupCountries(): List<selo.Nachipa01.domain.DialCountry> = listOf(selo.Nachipa01.domain.Dialing.ZAMBIA)
    fun currentUser(): SessionUser?
    suspend fun restoreSession(): SessionUser?
    /** True when this phone was last left signed out: log in opens at once, while [restoreSession] still makes sure. */
    fun lastSignedOut(): Boolean = false
    fun config(): Flow<PlatformConfig>
    fun adverts(): Flow<List<Advert>>
    suspend fun questionBank(): List<SecurityQuestion>

    suspend fun login(msisdn: String, pin: String): SessionUser
    suspend fun register(req: RegistrationRequest, onProgress: (String) -> Unit = {}): SessionUser
    /** Upload or replace identity documents while the account is pending verification. */
    suspend fun submitKycDocuments(docs: Map<String, Uri>, onProgress: (String) -> Unit = {}) {}
    suspend fun recoveryQuestions(msisdn: String): List<SecurityQuestion>?
    suspend fun verifyAnswers(msisdn: String, answers: List<QuestionAnswer>): String
    suspend fun resetPin(resetToken: String, newPin: String)
    suspend fun logout()
    /** Lipila account-holder lookup used before linking a payout wallet. */
    suspend fun lookupWallet(msisdn: String): selo.Nachipa01.domain.Payout.Lookup

    /* ---- Restaurant enterprise (Phase 2) */
    suspend fun restaurantApply(payload: Map<String, Any?>): String = throw BackendException("Restaurants aren't available in demo mode.")
    suspend fun restaurantMine(): RestaurantMine = RestaurantMine(emptyList(), emptyList())
    suspend fun domainCheck(slug: String, city: String?): DomainCheck = DomainCheck(slug, true, null, emptyList(), "$slug.selonachipa.com")
    suspend fun staffAccept(inviteId: String): String = throw BackendException("Restaurants aren't available in demo mode.")
    /** Courier fleets (Logistics Phase 4): current fleet and pending invitations; respond; leave. */
    suspend fun fleetMine(): Map<String, Any?> = mapOf("fleet" to null, "invites" to emptyList<Any>())
    suspend fun fleetRespond(inviteId: String, accept: Boolean) { throw BackendException("Courier fleets aren't available in demo mode.") }
    suspend fun fleetLeave() { throw BackendException("Courier fleets aren't available in demo mode.") }

    fun listings(category: String? = null): Flow<List<Listing>>
    fun buyerOrders(): Flow<List<Order>>
    fun order(id: String): Flow<Order?>
    suspend fun checkout(req: CheckoutRequest): String
    suspend fun confirmReceipt(orderId: String)

    fun sellerStats(): Flow<SellerStats>
    fun sellerOrders(): Flow<List<Order>>
    suspend fun confirmPack(orderId: String): selo.Nachipa01.data.model.ConfirmPackResult
    suspend fun uploadMedia(uris: List<Uri>, onProgress: (Float) -> Unit): List<String>
    /** Frames (already extracted on-device) + on-device labels → cloud LLM draft. */
    suspend fun runAiPipeline(mediaPaths: List<String>, prompt: String?, onStep: (Int) -> Unit, labels: List<Pair<String, Float>> = emptyList(), mediaType: String = "photo"): AiDraft
    suspend fun publishListing(draft: AiDraft, asDraft: Boolean): String

    fun riderStats(): Flow<RiderStats>
    fun availableJobs(): Flow<List<Order>>
    suspend fun setOnline(online: Boolean)
    /** The rider's online state as the server has it (stays on until they tap Go offline); null when unknown. */
    fun riderOnline(): Flow<Boolean?> = kotlinx.coroutines.flow.flowOf(null)
    suspend fun acceptJob(orderId: String)
    fun riderActiveJobs(): Flow<List<Order>>
    suspend fun markCollected(orderId: String)

    // ---------------- v6.3 rider post-login
    suspend fun declineJob(orderId: String)
    suspend fun rateBuyer(orderId: String, stars: Int)
    fun riderProfile(): Flow<RiderProfile?>
    /** Allowed keys: emergencyName, emergencyPhone, vehicle, plate, weeklyTargetNgwee, autoSettle. */
    suspend fun updateRiderProfile(changes: Map<String, Any?>, photo: Uri? = null)
    fun riderHistory(): Flow<List<RiderDelivery>>
    fun riderZones(): Flow<List<DeliveryZone>>
    suspend fun addZone(zoneId: String)
    fun workingHours(): Flow<List<WorkingDay>>
    suspend fun setWorkingHours(days: List<WorkingDay>)
    suspend fun fileClaim(category: ClaimCategory, amountNgwee: Long, description: String, photo: Uri?): String
    fun myClaims(): Flow<List<SocialFundClaim>>
    fun chatThreads(): Flow<List<ChatThread>>
    fun chatMessages(threadId: String): Flow<List<ChatMessage>>
    suspend fun sendChat(threadId: String, text: String)
    fun notifications(): Flow<List<AppNotification>>
    /** Marks inbox items as read (the unread dot and counts go away). */
    suspend fun markNotificationsRead(ids: List<String>) {}
    /** Rider demand map for a filter ("all", a group id or a category). */
    suspend fun demandMap(filter: String): DemandMap = DemoDemand.map(filter)
    /** Busy-zone alert choice: all, food, parcels, grocery_retail, custom (with groups) or off. */
    suspend fun setDemandAlerts(mode: String, groups: List<String>) {}
    /** Weekly Earnings Target bonus progress (null when unavailable). */
    suspend fun targetBonus(targetNgwee: Long, weekNetNgwee: Long): TargetBonus? = TargetBonus.demo(targetNgwee, weekNetNgwee)
    /** Full-balance withdrawal (riders, sellers, agents). The server reads the balance; the PIN is checked server-side. */
    suspend fun withdrawFull(pin: String): WithdrawOutcome
    /** Same, with an idempotency key: retrying the same request (double tap, lost connection) never withdraws twice. */
    suspend fun withdrawFull(pin: String, idempotencyKey: String): WithdrawOutcome = withdrawFull(pin)
    /** Selo Ledger statement for a period (server: wallet_statement); withdrawals carry their deductions. */
    suspend fun walletStatement(fromMs: Long, toMs: Long): Map<*, *> = DemoStatement.statement(fromMs, toMs)
    /** The same statement as CSV: file name and contents. */
    suspend fun walletStatementCsv(fromMs: Long, toMs: Long): Pair<String, String> = DemoStatement.csv(fromMs, toMs)
    /** Balance, locked amount, minimum and any in-flight withdrawal (drives the Withdraw button). */
    suspend fun walletStatus(): WalletStatus
    /** Listing Studio: (re)produce the professional version, or switch between studio and original media. */
    suspend fun studioStart(listingId: String): String?
    suspend fun studioApply(listingId: String, apply: Boolean)
    suspend fun setPayoutWallet(msisdn: String)
    suspend fun changePin(currentPin: String, newPin: String)
    /** What would be deleted, what is still open and any money left (account_deletion on the server). */
    suspend fun deletionCheck(): DeletionCheck
    /** Deletes the account for good and ends the session on this phone. The PIN is checked on the server. */
    suspend fun deleteAccount(pin: String, acceptSmallBalance: Boolean): DeletionResult
    /** "Keep my account": withdraws a deletion asked for on the website. */
    suspend fun cancelDeletion()
    /** Which app versions still work (platformConfig/appVersion). No limit when missing, unreadable or offline. */
    fun updatePolicy(): Flow<selo.Nachipa01.domain.UpdatePolicy> = kotlinx.coroutines.flow.flowOf(selo.Nachipa01.domain.UpdatePolicy.NONE)
    suspend fun updateSecurityQuestions(pin: String, answers: List<QuestionAnswer>)
    suspend fun reportIncident(r: IncidentReport): String
    /** Live chat availability: online flag and average reply time in minutes. */
    suspend fun supportStatus(): Pair<Boolean, Int>

    /** Viewable URL for a stored photo path (proof of delivery, claims). */
    suspend fun mediaUrl(path: String): String?

    // ---------------- multi-stop routing and turn-by-turn
    /** Coordinates of each order's pickup and drop-off (geocoded and cached server-side when the order has none). */
    suspend fun locateStops(orderIds: List<String>): Map<String, Pair<selo.Nachipa01.domain.route.LatLng?, selo.Nachipa01.domain.route.LatLng?>>
    /** Road directions through the stops in the given order, with turn-by-turn steps. */
    suspend fun directions(origin: selo.Nachipa01.domain.route.LatLng, stops: List<selo.Nachipa01.domain.route.Stop>, vehicle: String): selo.Nachipa01.domain.route.Directions

    // ------------------------------------------------ v6.1 discovery (feed, rails, search, social)
    /** Writes a batch of behaviour events to the append-only log. */
    suspend fun logEvents(events: List<selo.Nachipa01.data.events.BehaviourEvent>, variant: String?)
    suspend fun feed(sessionId: String?, count: Int = 8): FeedPage
    suspend fun homeRails(): List<Rail>
    // What the main screens showed last time, from this phone only: drawn at once while the calls above and below refresh them.
    suspend fun savedHomeRails(): List<Rail>? = null
    suspend fun savedStories(): List<Story>? = null
    suspend fun savedSellerDashboard(): SellerDashboard? = null
    suspend fun savedFeed(count: Int): List<Listing> = emptyList()
    suspend fun savedListing(id: String): Listing? = null
    suspend fun search(query: String, filters: SearchFilters): SearchResult
    suspend fun listing(id: String): Listing?
    fun likedIds(): Flow<Set<String>>
    fun likedListings(): Flow<List<Listing>>
    fun wishlists(): Flow<List<Wishlist>>
    suspend fun saveToWishlist(listingId: String, wishlistName: String)
    suspend fun createWishlist(name: String)
    fun following(): Flow<Set<String>>
    suspend fun setFollow(sellerUid: String, follow: Boolean)
    suspend fun shareToUser(listingId: String, phone: String)
    /** Tracked WhatsApp "Buy now" link for a live listing: returns the link and the ready-to-send WhatsApp text. */
    suspend fun createShareLink(listingId: String, channel: String = "whatsapp"): Pair<String, String>
    suspend fun setLeadConsent(consent: Boolean, ageBand: String?)

    // seller v6.1
    suspend fun sellerDashboard(): SellerDashboard
    suspend fun bulkListings(action: String, ids: List<String>?): Int
    suspend fun updateListing(id: String, changes: Map<String, Any?>)
    /** Fashion: whether sizes/colours are switched on, and the size systems (built-in plus admin-added). */
    suspend fun fashionSizeSystems(): Pair<Boolean, List<selo.Nachipa01.domain.SizeSystem>> = false to emptyList()
    /** Size systems, product types, preset colours and suggested size systems per product type. */
    suspend fun fashionCatalogue(): selo.Nachipa01.domain.FashionCatalogue = fashionSizeSystems().let { (on, list) -> selo.Nachipa01.domain.FashionCatalogue(on, list) }
    /** Fashion settings from the back office (switch, product types, templates switched off). */
    suspend fun fashionSettings(): selo.Nachipa01.domain.FashionSettings = selo.Nachipa01.domain.FashionSettings()
    /** Seller collections: the seller's own (seller app), and the newest in the buyer's country (Fashion hub). */
    suspend fun sellerCollections(): List<selo.Nachipa01.domain.FashionCollection> = emptyList()
    suspend fun saveCollection(id: String?, name: String, listingIds: List<String>): selo.Nachipa01.domain.FashionCollection = throw BackendException("Collections aren't available yet.")
    suspend fun deleteCollection(id: String) { throw BackendException("Collections aren't available yet.") }
    suspend fun fashionCollections(): List<selo.Nachipa01.domain.FashionCollection> = emptyList()
    /** Fashion hub: filtered fashion listings in the buyer's country, with filter counts. */
    suspend fun fashionBrowse(filters: selo.Nachipa01.domain.FashionFilters, offset: Int = 0): selo.Nachipa01.domain.FashionPage =
        throw BackendException("Fashion isn't available yet.")
    /** Fashion Creation Studio: AI draft from the listing's photos, catalogue versions of a photo, and the seller's Apply. */
    suspend fun fashionAnalyze(listingId: String, photos: List<String>, audience: String?, productType: String?, instruction: String?): selo.Nachipa01.domain.FashionDraft =
        throw BackendException("The Fashion Studio isn't available yet.")
    suspend fun fashionEnhance(listingId: String, photo: String): List<selo.Nachipa01.domain.EnhancedPhoto> = throw BackendException("The Fashion Studio isn't available yet.")
    suspend fun fashionApply(listingId: String, title: String, description: String, tags: List<String>, info: selo.Nachipa01.domain.FashionInfo,
                             brandConfirmed: Boolean, materialConfirmed: Boolean, mainPhotoUrl: String?) { throw BackendException("The Fashion Studio isn't available yet.") }
    /** Fashion: saves the seller's sizes, colours, stock, SKUs and prices (the server checks everything). */
    suspend fun saveListingVariants(listingId: String, variants: List<selo.Nachipa01.domain.ListingVariant>, fashion: selo.Nachipa01.domain.FashionInfo?): List<selo.Nachipa01.domain.ListingVariant> =
        throw BackendException("Sizes and colours aren't available yet.")
    suspend fun saveSellerSettings(settings: Map<String, Any?>)
    suspend fun publishListingV2(req: PublishRequest): String

    // ------------------------------------------------ v6.2 payments + paid promotions
    /** Starts a new mobile-money prompt for an unpaid order on a different (or the same) number. */
    suspend fun retryPayment(orderId: String, walletMsisdn: String)
    suspend fun estimateAudience(t: Targeting, reach: BoostReach): Int
    /** Creates a Boost or Feed Story and sends the payment prompt; the promotion goes ACTIVE when the payment is confirmed. */
    suspend fun createPromotion(type: String, listingId: String, reach: BoostReach, days: Int, t: Targeting, walletMsisdn: String): String
    suspend fun retryPromotionPayment(promoId: String, walletMsisdn: String)
    fun promotion(id: String): Flow<Promotion?>
    fun myPromotions(): Flow<List<Promotion>>
    suspend fun stories(): List<Story>

    // ------------------------------------------------ v6.4 shared address system
    suspend fun addressSuggestions(input: String, cityId: String? = null, nearLat: Double? = null, nearLng: Double? = null): List<AddressSuggestion>
    suspend fun placeDetails(id: String): Place
    suspend fun reverseGeocode(lat: Double, lng: Double): Place
    suspend fun routeDistance(from: Place, to: Place): RouteDistance
    /** Saves a confirmed point to the shared platform address store (deduplicated server-side). Returns its id. */
    suspend fun savePlace(p: Place, source: String = "user"): String
    fun savedAddresses(): Flow<List<SavedAddress>>
    suspend fun saveMyAddress(nickname: String, p: Place, makeDefault: Boolean = false): String
    suspend fun deleteMyAddress(id: String)
    suspend fun orderQuote(items: List<OrderItem>, dropoff: Place?, pickupSms: Boolean = false, smsCouponCode: String? = null, fulfilment: String = "delivery", vehicleCategory: String? = null, promoCode: String? = null): OrderQuoteResult
    /** The buyer's 4-digit pickup code for a restaurant collection order. */
    suspend fun orderPickupCode(orderId: String): String? = null

    // ------------------------------------------------ v6.4 parcels
    suspend fun parcelQuote(pickup: Place, dropoff: Place, insured: Boolean, declaredNgwee: Long, pickupSms: Boolean = false, smsCouponCode: String? = null,
                            weightBand: String? = null, vehicleCategory: String? = null): ParcelQuoteResult
    suspend fun createParcel(r: NewParcel): String
    /** Emits once when this account signs in on another phone (this phone must then sign out). */
    fun sessionReplaced(): kotlinx.coroutines.flow.Flow<Boolean> = kotlinx.coroutines.flow.emptyFlow()
    /** Places this person can send a parcel from: pinned shop, own pinned location, restaurant branches, business sites. */
    suspend fun myPinnedPlaces(): List<Pair<String, Place>> = emptyList()
    /** Seller at their shop: exact confirmed spot + words for riders (area, stand, road, landmark). Returns the rider's pickup line. */
    suspend fun saveShopSpot(p: Place, accuracyM: Float?, area: String, standNo: String, road: String, landmark: String): String? { saveMyLocation(p); return null }
    /** Inter-town routes open for booking (none until SeloNaChipa switches the service on). */
    suspend fun intertownRoutes(): List<IntertownRoute> = emptyList()
    suspend fun intertownQuote(routeId: String, mode: String, pickup: Place, dropoff: Place?, weightBand: String, insured: Boolean, declaredNgwee: Long): ParcelQuoteResult =
        throw IllegalStateException("Inter-town delivery isn't available yet.")
    fun myParcels(): Flow<List<Parcel>>
    fun parcel(id: String): Flow<Parcel?>
    /** The 4-digit Pickup PIN — visible to the sender only. */
    fun parcelPickupPin(id: String): Flow<String?>
    suspend fun retryParcelPayment(id: String, walletMsisdn: String)
    suspend fun cancelParcel(id: String): Long
    suspend fun editParcelReceiver(id: String, name: String, msisdn: String)
    suspend fun confirmParcelPickup(id: String, pin: String)
    suspend fun setRiderAreas(cityId: String, neighbourhoods: List<String>, wholeCity: Boolean = false)
    suspend fun riderAreas(): RiderAreas?
    suspend fun pingLocation(lat: Double, lng: Double, accuracy: Float?, trail: List<Triple<Double, Double, Long>> = emptyList())

    // ------------------------------------------------ v6.4 delivery confirmation (parcels + orders). kind = "parcel" | "order"
    suspend fun requestDeliveryCode(kind: String, id: String, lat: Double?, lng: Double?, resend: Boolean = false, smsOnly: Boolean = false): CodeRequestResult
    suspend fun verifyDeliveryCode(kind: String, id: String, code: String, lat: Double?, lng: Double?): CodeVerifyResult
    suspend fun receiverUnavailable(kind: String, id: String, lat: Double?, lng: Double?): Long
    suspend fun respondUnavailable(kind: String, id: String, action: String, name: String? = null, msisdn: String? = null)
    suspend fun confirmReceipt(kind: String, id: String)
    suspend fun rateDelivery(kind: String, id: String, stars: Int, comment: String = "")
    suspend fun reportIssue(kind: String, id: String, type: String, description: String): String
    suspend fun ackDeliveryCode(kind: String, id: String)
    suspend fun attachProofOfDelivery(kind: String, id: String, photo: Uri)

    // ------------------------------------------------ v6.4 account + support
    /** Beem OTP: sends the SMS PIN; returns Beem's pinId and the expiry (the PIN itself never reaches the app). */
    suspend fun sendSignupOtp(msisdn: String, appContext: String = "signup"): OtpChallenge
    /** Verifies the PIN against the pinId issued to that number; returns the one-time registration token. */
    suspend fun verifySignupOtp(msisdn: String, pinId: String, pin: String): String
    /** During registration (before an account exists) the verified OTP token authorises address search. */
    fun setPreAuth(msisdn: String?, otpToken: String?) {}
    /** Saves the user's permanent location (buyer delivery / seller store / agent base), geocoded once server-side. */
    suspend fun saveMyLocation(p: Place)
    /** Public store markers near a point ("shops near you" map). */
    suspend fun nearbyStores(lat: Double, lng: Double): List<StoreLocation>
    /** Restaurants, lodges, filling stations, health, banks/ATMs and supermarkets around a point (OpenStreetMap, cached by the server). Demo: sample pins. */
    suspend fun nearbyPlaces(lat: Double, lng: Double): PlacesResult = PlacesResult(listOf(
        MapPlace("demo1", "Demo restaurant", "food", lat + .004, lng + .003), MapPlace("demo2", "Demo lodge", "lodging", lat - .005, lng + .006),
        MapPlace("demo3", "Demo filling station", "fuel", lat + .007, lng - .004), MapPlace("demo4", "Demo pharmacy", "health", lat - .003, lng - .006),
        MapPlace("demo5", "Demo ATM", "money", lat + .002, lng - .008), MapPlace("demo6", "Demo supermarket", "shopping", lat - .008, lng - .002)))
    /** A shop's public page with its live products. */
    suspend fun shopProfile(sellerUid: String): ShopProfile
    /** Profile picture for any user (camera or gallery); returns the new photo URL. */
    suspend fun setProfilePhoto(uri: android.net.Uri): String
    /** Payment receipts issued to me (or on my behalf); [refId] = an order, parcel or promotion id. */
    suspend fun receipts(refId: String? = null): List<Receipt>
    suspend fun myQuestions(): List<SecurityQuestion>
    suspend fun updateProfile(changes: Map<String, Any?>)
    fun notificationPrefs(): Flow<Map<String, Boolean>>
    suspend fun saveNotificationPrefs(prefs: Map<String, Boolean>)
    fun paymentWallets(): Flow<List<String>>
    suspend fun savePaymentWallets(wallets: List<String>)
    fun supportTickets(): Flow<List<SupportTicket>>
    fun ticketMessages(id: String): Flow<List<TicketMessage>>
    suspend fun createTicket(subject: String, category: String, message: String, orderRef: String): String
    suspend fun replyTicket(id: String, text: String)

    // ------------------------------------------------ v6.9 growth & safety
    suspend fun campaigns(): List<Campaign>
    suspend fun saveCampaign(c: CampaignDraft): String
    suspend fun setCampaignStatus(id: String, status: String)
    /** Uploads the product photo and returns the AI promotional image, description and social copy. */
    suspend fun generateAd(photo: android.net.Uri, productName: String, priceNgwee: Long, offer: String): AdPack
    suspend fun performanceReport(month: String?): PerformanceReport
    suspend fun safetyStatus(): SafetyStatus
    suspend fun setRiderInsurance(on: Boolean, acceptedTerms: Boolean = false): SafetyStatus
    suspend fun completeLesson(id: String): SafetyStatus
    /** kind = "SOS" (texts the emergency contact) or "SHARE" (live link only). */
    suspend fun sendSos(lat: Double, lng: Double, accuracy: Float?, kind: String, note: String = ""): SosResult
    suspend fun closeSos(alertId: String, safe: Boolean)
    suspend fun riderIdCard(): RiderIdCard
    suspend fun addDeliveryEvidence(kind: String, id: String, photo: android.net.Uri, stage: String, lat: Double?, lng: Double?): Int

    // ------------------------------------------------ Guardian (off by default; the demo build has it off)
    suspend fun guardianStatus(): GuardianStatus = GuardianStatus()
    suspend fun guardianAddContact(name: String, phone: String, relation: String): String = throw BackendException(GUARDIAN_OFF)
    suspend fun guardianResendCode(contactId: String): Unit = throw BackendException(GUARDIAN_OFF)
    suspend fun guardianVerifyContact(contactId: String, code: String): ContactVerifyResult = throw BackendException(GUARDIAN_OFF)
    suspend fun guardianRemoveContact(contactId: String): Unit = throw BackendException(GUARDIAN_OFF)
    suspend fun guardianSettings(silentSos: Boolean? = null, currentPin: String? = null, distressPin: String? = null, clearDistressPin: Boolean = false): Pair<Boolean, Boolean> = throw BackendException(GUARDIAN_OFF)
    /** kind = "sos" | "share"; silent = true sends a silent SOS (returns null: nothing on screen). */
    suspend fun guardianSos(lat: Double?, lng: Double?, accuracy: Float?, kind: String = "sos", silent: Boolean = false, tripId: String? = null, note: String = ""): GuardianSosResult? = throw BackendException(GUARDIAN_OFF)
    suspend fun guardianUpdate(incidentId: String, lat: Double? = null, lng: Double? = null, accuracy: Float? = null, safe: Boolean = false): Unit = throw BackendException(GUARDIAN_OFF)
    suspend fun guardianPing(lat: Double, lng: Double, accuracy: Float?) {}

    // ------------------------------------------------ Passenger trips (off by default)
    suspend fun tripQuote(pickup: Place, dropoff: Place, seats: Int, stops: List<Place> = emptyList()): TripQuote = throw BackendException(TRIPS_OFF)
    /** Is Book a Ride on at this point (null = where I registered)? */
    suspend fun rideAvailability(lat: Double?, lng: Double?): RideAvailability = RideAvailability(false, false, "your area", false, TRIPS_OFF)
    /** "Tell us you want rides here": records demand for this area; returns the thank-you message. */
    suspend fun rideDemand(lat: Double?, lng: Double?): String = "Thanks. We've noted that you want rides here."
    /** Free drivers around a pickup before booking (null when rides are off or unavailable). */
    suspend fun rideNearby(pickup: Place): RideNearby? = null
    suspend fun tripRequest(pickup: Place, dropoff: Place, seats: Int, categoryId: String, expectedFareNgwee: Long, walletMsisdn: String, shareWithContacts: Boolean, note: String,
                            extras: TripExtras = TripExtras()): String = throw BackendException(TRIPS_OFF)
    /** Offers mode: the drivers' live offers on my ride, cheapest first; choosing one assigns that driver at that fare. */
    suspend fun tripOffers(tripId: String): DriverBids = DriverBids(emptyList(), 0, "ZMW")
    suspend fun tripChooseOffer(tripId: String, riderUid: String): Unit = throw BackendException(TRIPS_OFF)
    /** Driver: make an offer on a ride in offers mode (null fare = at the passenger's proposed or standard fare). */
    suspend fun riderTripBid(tripId: String, fareNgwee: Long?): Unit = throw BackendException(TRIPS_OFF)
    // ------------------------------------------------ Carpooling (off by default)
    suspend fun carpoolSearch(pickup: Place, dropoff: Place, seats: Int): List<CarpoolHit> = throw BackendException(CARPOOL_OFF)
    suspend fun carpoolBook(journeyId: String, seats: Int, pickup: Place, dropoff: Place): String = throw BackendException(CARPOOL_OFF)
    suspend fun carpoolSeat(seatId: String): CarpoolSeat = throw BackendException(CARPOOL_OFF)
    suspend fun carpoolCancelSeat(seatId: String): Unit = throw BackendException(CARPOOL_OFF)
    suspend fun carpoolPay(seatId: String, walletMsisdn: String): Unit = throw BackendException(CARPOOL_OFF)
    suspend fun carpoolConfirm(seatId: String): Unit = throw BackendException(CARPOOL_OFF)
    suspend fun carpoolReportIssue(seatId: String, text: String): Unit = throw BackendException(CARPOOL_OFF)
    suspend fun carpoolMine(): CarpoolMine = CarpoolMine(emptyList(), emptyList())
    suspend fun carpoolPriceCap(origin: Place, destination: Place): CarpoolPriceCap = throw BackendException(CARPOOL_OFF)
    suspend fun carpoolPublish(origin: Place, destination: Place, departAtMs: Long, seats: Int, pricePerSeatNgwee: Long): String = throw BackendException(CARPOOL_OFF)
    suspend fun carpoolJourney(journeyId: String): CarpoolJourney = throw BackendException(CARPOOL_OFF)
    /** Driver actions on one booking: respond (accept/decline), arrived, PIN, board, no-show, drop. */
    suspend fun carpoolDriver(action: String, args: Map<String, Any?>): Map<String, Any?> = throw BackendException(CARPOOL_OFF)
    suspend fun tripRetryPayment(tripId: String, walletMsisdn: String): Unit = throw BackendException(TRIPS_OFF)
    /** Rider: per-service approvals, document expiry and reliability; `set` updates operator details or requests services. */
    suspend fun riderOperatorProfile(set: Map<String, Any?>? = null): OperatorProfile? = null
    /** Pay at boarding: sends the mobile money prompt once the driver has checked the PIN. */
    suspend fun tripPay(tripId: String, walletMsisdn: String): Unit = throw BackendException(TRIPS_OFF)
    suspend fun tripGet(tripId: String): TripDetail = throw BackendException(TRIPS_OFF)
    suspend fun tripMine(): List<TripRow> = emptyList()
    suspend fun tripVerifyDriver(tripId: String, code: String): Boolean = throw BackendException(TRIPS_OFF)
    suspend fun tripCancel(tripId: String, reason: String): Unit = throw BackendException(TRIPS_OFF)
    suspend fun tripConfirmArrival(tripId: String): Unit = throw BackendException(TRIPS_OFF)
    suspend fun tripReportIssue(tripId: String, text: String): Unit = throw BackendException(TRIPS_OFF)
    suspend fun tripCheckInOk(tripId: String): Unit = throw BackendException(TRIPS_OFF)
    suspend fun tripNearbyDrivers(tripId: String): NearbyDrivers? = null
    suspend fun tripRoute(tripId: String): TripRoute? = null
    /** Text my verified Guardian contacts the live trip link (now if the trip has started, otherwise when it starts). */
    suspend fun tripShareContacts(tripId: String): Boolean = throw BackendException(GUARDIAN_OFF)
    suspend fun riderTripOffers(): TripOffers = TripOffers(emptyList(), null)
    suspend fun riderAcceptTrip(tripId: String): Unit = throw BackendException(TRIPS_OFF)
    suspend fun riderDeclineTrip(tripId: String): Unit = throw BackendException(TRIPS_OFF)
    suspend fun riderWithdrawTrip(tripId: String, reason: String): Unit = throw BackendException(TRIPS_OFF)
    suspend fun riderTripArrived(tripId: String, lat: Double?, lng: Double?): Unit = throw BackendException(TRIPS_OFF)
    /** A wrong PIN throws with the attempts left. */
    /** Boarding trips: a correct PIN returns "AWAITING_PAYMENT"; once paid, calling again (no PIN) starts: "IN_PROGRESS". */
    suspend fun riderTripStart(tripId: String, pin: String): String = throw BackendException(TRIPS_OFF)
    /** Returns the new status: COMPLETED or AWAITING_CONFIRMATION. */
    suspend fun riderTripEnd(tripId: String, lat: Double?, lng: Double?): String = throw BackendException(TRIPS_OFF)

    /* Blue tick (paid Verified Seller badge) */
    suspend fun blueTick(): BlueTickInfo = throw BackendException("The blue tick needs the live app.")
    /** Uploads any new document photos, then saves; returns what's still missing. */
    suspend fun blueTickSave(d: BlueTickDraft, onProgress: (String) -> Unit = {}): List<String> = throw BackendException("The blue tick needs the live app.")
    /** Pays the non-refundable fee (or resubmits free after "more information needed"); returns the message to show. */
    suspend fun blueTickSubmit(msisdn: String?, acceptNonRefundable: Boolean): String = throw BackendException("The blue tick needs the live app.")
}

const val GUARDIAN_OFF = "Guardian isn't switched on in your country yet."
const val TRIPS_OFF = "Passenger trips aren't available in your area yet."
const val CARPOOL_OFF = "Carpooling isn't available in your area yet."

/** Everything the AI pre-fill + review screen sends when posting (PRD v6.1 §4.1). */
data class PublishRequest(
    val mediaType: String, val videoPath: String?, val photoPaths: List<String>, val thumbPath: String?, val durationMs: Long,
    val title: String, val description: String, val priceNgwee: Long, val category: String, val condition: String, val availability: String,
    val province: String, val district: String, val location: String, val tags: List<String>, val discountPct: Double, val aiUsed: Boolean, val asDraft: Boolean,
    val area: String = "", val standNo: String = "", val lat: Double? = null, val lng: Double? = null,
    /** Quantity available; null = available but not counted. */
    val stock: Int? = null,
    /** Studio editing summary (clips, speeds, look, overlays, background) — see StudioEffects.meta. */
    val studioEdit: Map<String, Any?>? = null,
)

open class BackendException(message: String) : Exception(message)
/** The application is held until the registration fee is paid; [canRetry] = the prompt failed and can be sent again. */
class RegistrationPendingException(val regId: String, message: String, val canRetry: Boolean) : BackendException(message)
/** The "number verified" pass is gone (expired or used): the person must confirm their number with a new SMS code. */
class OtpRequiredException(message: String) : BackendException(message)
/** Shown whenever a request fails for lack of connectivity (screens offer a retry). */
const val NETWORK_ERROR = "No connection. Check your mobile data or Wi-Fi and try again."

/** A restaurant organisation the signed-in person belongs to (Phase 2). */
data class OrgSummary(val orgId: String, val name: String, val status: String, val role: String, val hqUrl: String?,
                      val proposedSlug: String?, val reviewNote: String?)
data class OrgInvite(val inviteId: String, val orgName: String, val role: String)
data class RestaurantMine(val orgs: List<OrgSummary>, val invites: List<OrgInvite>)
data class DomainCheck(val slug: String, val available: Boolean, val problem: String?, val suggestions: List<String>, val host: String)
