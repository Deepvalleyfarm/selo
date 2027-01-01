package selo.Nachipa01.ui

import android.net.Uri
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.stateIn
import selo.Nachipa01.data.model.Advert
import selo.Nachipa01.data.model.PlatformConfig
import selo.Nachipa01.data.model.SessionUser
import selo.Nachipa01.data.repo.AiDraft
import selo.Nachipa01.data.repo.Backend

/** App-wide state: session, live platform config (synced from back office) and listing drafts. */
class AppState(val backend: Backend) : ViewModel() {
    val session = mutableStateOf<SessionUser?>(null)
    val config: StateFlow<PlatformConfig> = backend.config().stateIn(viewModelScope, SharingStarted.Eagerly, PlatformConfig())
    val updatePolicy: StateFlow<selo.Nachipa01.domain.UpdatePolicy> = backend.updatePolicy().stateIn(viewModelScope, SharingStarted.Eagerly, selo.Nachipa01.domain.UpdatePolicy.NONE)
    val adverts: StateFlow<List<Advert>> = backend.adverts().stateIn(viewModelScope, SharingStarted.Eagerly, emptyList())

    /** The session saved on this phone, read in the background from the moment the app starts (null: show log in). */
    @Volatile var firstScreenKnown = false
    val restored: kotlinx.coroutines.Deferred<SessionUser?> by lazy { viewModelScope.async(kotlinx.coroutines.Dispatchers.Default) { runCatching { backend.restoreSession() }.getOrNull() } }

    /** Last number used on this device, shown masked on the welcome screen. */
    val rememberedMsisdn = mutableStateOf<String?>(null)
    val rememberedName = mutableStateOf<String?>(null)
    val rememberedFullName = mutableStateOf<String?>(null)
    val rememberedRole = mutableStateOf<selo.Nachipa01.data.model.Role?>(null)
    /** Set after 5 wrong PINs; the login keypad stays grey until then (epoch ms). */
    val pinLockedUntil = mutableStateOf(0L)

    // Listing creation flow (seller and agent)
    val capturedMedia = mutableStateListOf<Uri>()
    val listingPrompt = mutableStateOf<String?>(null)
    val aiDraft = mutableStateOf<AiDraft?>(null)

    /** Writes the "forget this device's last user" change to private storage (set by MainActivity). */
    var persistForget: () -> Unit = {}

    /**
     * "Log in with a different account": forget the last user on this phone (number, name, role, PIN-lock timer and their
     * cart) so the welcome screen asks for a fresh number and PIN, exactly like a first login. The server still enforces
     * every account's own PIN lockout.
     */
    fun forgetRememberedUser() {
        rememberedMsisdn.value = null; rememberedName.value = null; rememberedFullName.value = null; rememberedRole.value = null
        pinLockedUntil.value = 0L
        cart.clear(); saveCart()
        persistForget()
    }

    /** The account was deleted on the server: nothing of it stays on this phone's screens, and the welcome screen opens. */
    fun accountDeleted() {
        session.value = null
        forgetRememberedUser()
        info("Your account is deleted.")
        navRequest.value = "welcome"
    }

    fun signedIn(user: SessionUser) {
        val first = session.value == null
        session.value = user
        if (first) tracker.sessionStart(android.os.Build.MODEL ?: "android", selo.Nachipa01.BuildConfig.VERSION_NAME)
        rememberedMsisdn.value = user.msisdn
        rememberedName.value = user.firstName
        rememberedFullName.value = user.fullName
        rememberedRole.value = user.role
    }

    /** Clips recorded or picked for the video studio (Phase 2), mixed into one advert by the editor. */
    val videoClips = mutableStateListOf<selo.Nachipa01.domain.VideoEdit.Clip>()
    /** Set when a new seller chose Restaurant / Fast food at sign-up: the restaurant form opens next, pre-filled. */
    val restaurantPrefill = mutableStateOf<selo.Nachipa01.domain.RestaurantForm.State?>(null)
    /** Set when a new seller chose Car dealer or Real estate at sign-up: their setup opens next. */
    val nextAfterSignup = mutableStateOf<String?>(null)
    /** Phase 3 studio styling: look, transition between clips, animated overlays, photo background. */
    val studioLook = mutableStateOf(selo.Nachipa01.domain.StudioEffects.LOOKS.first())
    val studioTransition = mutableStateOf(selo.Nachipa01.domain.StudioEffects.Transition.NONE)
    val studioOverlays = mutableStateOf(selo.Nachipa01.domain.StudioEffects.Overlays())
    val photoBackground = mutableStateOf<selo.Nachipa01.domain.StudioEffects.Background?>(null)
    /** Background for a video advert; applied on the server after posting (Listing Studio). */
    val videoBackground = mutableStateOf<selo.Nachipa01.domain.StudioEffects.Background?>(null)
    /** What the studio did, sent with the listing (analytics + the server's background pass). */
    val studioEditMeta = mutableStateOf<Map<String, Any?>?>(null)

    /** Where the seller stood when they tapped "Use where I am" (sent with the listing for distance search). */
    val listingGeo = mutableStateOf<Pair<Double, Double>?>(null)
    fun resetListingFlow() { listingGeo.value = null;  capturedMedia.clear(); videoClips.clear(); studioLook.value = selo.Nachipa01.domain.StudioEffects.LOOKS.first(); studioTransition.value = selo.Nachipa01.domain.StudioEffects.Transition.NONE; studioOverlays.value = selo.Nachipa01.domain.StudioEffects.Overlays(); photoBackground.value = null; videoBackground.value = null; studioEditMeta.value = null; listingPrompt.value = null; aiDraft.value = null; listingMediaType.value = "video"; videoDurationMs.value = 0 }

    // ---------------- v6.1 discovery
    /** Behaviour events flow to the append-only log, tagged with the A/B variant the feed was served with. */
    val variant = mutableStateOf<String?>(null)
    val tracker = selo.Nachipa01.data.events.EventTracker { batch -> backend.logEvents(batch, variant.value) }
    fun track(e: selo.Nachipa01.data.events.BehaviourEvent) { if (session.value != null) tracker.log(e) }
    val recentSearches = mutableStateListOf<String>()
    /** Listing opened from a selonachipa:// or /l/ link; shown once the user is signed in. */
    val pendingListingId = mutableStateOf<String?>(null)
    /** A screen tapped before log in (e.g. a banner for a car or property), opened once a session exists. */
    val pendingRoute = mutableStateOf<String?>(null)
    /** WhatsApp "Buy now" / shared listing link waiting for a session (saved on the phone by MainActivity). */
    val pendingLink = mutableStateOf<selo.Nachipa01.domain.PendingLink?>(null)
    var persistPendingLink: (selo.Nachipa01.domain.PendingLink?) -> Unit = {}
    /** Share id per listing, so an order placed from a Buy now link is credited to whoever shared it. */
    val shareIdFor = mutableMapOf<String, String>()
    val listingMediaType = mutableStateOf("video")
    val videoDurationMs = mutableStateOf(0L)
    /** Storage paths after upload: the video (or ordered photos), the cover frame and the frames sent to the AI. */
    val uploaded = mutableStateOf<UploadedMedia?>(null)
    /** Set when AI auto-fill failed or timed out; the review form then starts empty and says why. */
    val aiFallback = mutableStateOf<String?>(null)
    val onDeviceCategory = mutableStateOf<String?>(null)
    val listingForm = mutableStateOf<ListingForm?>(null)

    // ---------------- cart (v6.2, persistent since v6.4). One seller per order, so escrow and delivery stay one leg.
    val cart = mutableStateListOf<selo.Nachipa01.data.model.CartItem>()
    val cartCount get() = cart.sumOf { it.qty }
    /** Set by MainActivity: writes "listingId:qty,…" to private storage after every change (cart survives restarts). */
    var persistCart: (String) -> Unit = {}
    private fun saveCart() = persistCart(cart.joinToString(",") { "${it.key}:${it.qty}" })
    fun inStock(l: selo.Nachipa01.data.model.Listing) = l.stock > 0 && !l.availability.equals("Sold out", true) && l.status == "live"

    /** Adds [qty] units. Returns a message for the toast (added, replaced the other seller's cart, or out of stock). */
    fun addToCart(l: selo.Nachipa01.data.model.Listing, qty: Int = 1, variant: selo.Nachipa01.domain.ListingVariant? = null): String? {
        if (!inStock(l)) return "${l.title} is out of stock."
        if (l.isExternal) return "${l.title} is sold on ${l.originPlatform ?: "another platform"}. Tap Buy on ${l.originPlatform ?: "platform"} to order it there."
        // Fashion: a size (and colour) must be chosen, and only an in-stock one.
        if (l.hasVariants && variant == null) return "Choose a size for ${l.title}."
        if (variant != null && variant.stock <= 0) return "${l.title} in ${variant.label} is sold out."
        val notice = if (cart.isNotEmpty() && cart.first().listing.sellerUid != l.sellerUid) { cart.clear(); "Your cart now holds items from ${l.sellerName} only. One seller per order keeps delivery in one trip." } else null
        val line = selo.Nachipa01.data.model.CartItem(l, qty, variant)
        val i = cart.indexOfFirst { it.key == line.key }
        val max = line.maxQty
        if (i >= 0) cart[i] = cart[i].copy(listing = l, variant = variant, qty = (cart[i].qty + qty).coerceAtMost(max)) else cart.add(line.copy(qty = qty.coerceIn(1, max)))
        saveCart()
        return notice
    }
    /** [key] is the cart line (product, or product#size for fashion). */
    fun setQty(key: String, qty: Int) {
        val i = cart.indexOfFirst { it.key == key }; if (i < 0) return
        if (qty <= 0) cart.removeAt(i) else cart[i] = cart[i].copy(qty = qty.coerceAtMost(cart[i].maxQty))
        saveCart()
    }
    /** Removes cart lines by key; a bare product id removes every size of that product. */
    fun removeFromCart(keys: Collection<String>) { cart.removeAll { it.key in keys || it.listing.id in keys }; saveCart() }
    /** Restores the saved cart, refreshing each listing so price and stock are current. */
    fun restoreCart(saved: String?) {
        if (saved.isNullOrBlank() || cart.isNotEmpty()) return
        val wanted = saved.split(",").mapNotNull { e -> e.split(":").takeIf { it.size == 2 }?.let { (id, q) -> q.toIntOrNull()?.let { id to it } } }
        kotlinx.coroutines.MainScope().launch {
            wanted.forEach { (key, q) ->
                val (id, variantId) = key.split("#", limit = 2).let { it[0] to it.getOrNull(1) }
                runCatching { kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) { backend.listing(id) } }.getOrNull()?.let { l ->
                    val v = variantId?.let { vid -> l.variants.firstOrNull { it.id == vid } }
                    // A saved size that no longer exists is dropped; the buyer picks again.
                    if (variantId == null && !l.hasVariants || v != null) cart.add(selo.Nachipa01.data.model.CartItem(l, q.coerceAtLeast(1), v))
                }
            }
        }
    }

    // ---------------- app-wide toast and navigation requests (product buttons live deep inside lists and sheets)
    val toast = mutableStateOf<String?>(null)
    /** "ok" (green tick), "error" (red, stays longer) or "info". Set through [ok] / [fail] / [info]. */
    val toastKind = mutableStateOf("info")
    fun ok(msg: String) { toastKind.value = "ok"; toast.value = msg }
    fun fail(msg: String?) { toastKind.value = "error"; toast.value = msg?.takeIf { it.isNotBlank() } ?: "Something went wrong. Please try again." }
    fun info(msg: String) { toastKind.value = "info"; toast.value = msg }
    /**
     * Runs a user action and always tells the user how it went: [okMsg] on success, the server's reason on failure.
     * Returns the result, or null when it failed.
     */
    suspend fun <T> attempt(okMsg: String?, block: suspend () -> T): T? = try {
        block().also { if (okMsg != null) ok(okMsg) }
    } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Throwable) { fail(e.message); null }
    val navRequest = mutableStateOf<String?>(null)
    /** Guardian status for the signed-in user (null until loaded; off unless switched on for their country). */
    val guardian = mutableStateOf<selo.Nachipa01.data.model.GuardianStatus?>(null)
    /** A seller order notification (selo://seller/orders/{id}) opens the seller's Orders tab, where Confirm & pack is. */
    val sellerTabRequest = mutableStateOf<String?>(null)
    /** Rider screen opened from a notification (e.g. "demand" for a busy-zone alert). */
    val riderScreenRequest = mutableStateOf<String?>(null)
    /** Checkout link on another platform to open in the browser (Open Network listings). */
    val openExternal = mutableStateOf<String?>(null)
    /**
     * Sign-up codes already sent, by number, so leaving and re-opening the "Verify your number" step (Back/Next,
     * rotation) reuses the code on its way instead of requesting another SMS. Value: challenge + when it was sent.
     */
    val otpSent = mutableMapOf<String, Pair<selo.Nachipa01.data.model.OtpChallenge, Long>>()
    /** Until when "Resend code" stays paused for a number after a refused or failed request (epoch ms). */
    val otpResendPausedUntil = mutableMapOf<String, Long>()
    /** Buy: put the item in the cart if it isn't there, then open checkout with just that item selected. */
    fun buyNow(l: selo.Nachipa01.data.model.Listing, variant: selo.Nachipa01.domain.ListingVariant? = null) {
        if (!inStock(l)) { toast.value = "${l.title} is out of stock."; return }
        if (l.isExternal) { openExternal.value = l.checkoutUrl; return }
        if (l.hasVariants && variant == null) { toast.value = "Choose a size for ${l.title}."; return }
        val key = selo.Nachipa01.data.model.CartItem(l, 1, variant).key
        if (cart.none { it.key == key }) { val n = addToCart(l, 1, variant); if (n != null && cart.none { it.key == key }) { toast.value = n; return }; n?.let { toast.value = it } }
        navRequest.value = "checkout/cart?select=$key"
    }
}

val LocalAppState = compositionLocalOf<AppState> { error("AppState not provided") }

data class UploadedMedia(val videoPath: String?, val photoPaths: List<String>, val thumbPath: String?, val framePaths: List<String>, val photoByUri: Map<String, String> = emptyMap())

/** The editable listing on the AI pre-fill screen; [reviewed] holds the fields the seller has confirmed. */
data class ListingForm(
    val title: String = "", val description: String = "", val price: String = "", val category: String = "", val condition: String = "",
    val availability: String = "In Stock", val province: String = "",
    /** Quantity available: blank = available, not counted; a number is tracked and goes down with each sale. */
    val stock: String = "", val district: String = "", val location: String = "",
    /** Where buyers find the seller: area, market or neighbourhood (e.g. Kabwata Market) and the shop / stand number. */
    val area: String = "", val standNo: String = "",
    /** Road the shop is on, from the confirmed pin (riders see "on <road> · near <landmark>"). */
    val road: String = "", val shopPinned: Boolean = false,
    val tags: List<String> = emptyList(), val discountPct: String = "", val priceHint: String? = null, val aiUsed: Boolean = false,
    val reviewed: Set<String> = emptySet(),
) {
    companion object { val FIELDS = listOf("title", "description", "price", "category", "condition", "availability", "location", "tags") }
    val allReviewed get() = FIELDS.all { it in reviewed }
}
