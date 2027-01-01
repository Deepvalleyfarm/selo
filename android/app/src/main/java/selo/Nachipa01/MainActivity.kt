package selo.Nachipa01

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.core.content.edit
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import selo.Nachipa01.ui.AppState
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.UpdateGate
import selo.Nachipa01.ui.nav.SeloNavHost
import selo.Nachipa01.ui.theme.SeloTheme

class MainActivity : ComponentActivity() {
    private val state: AppState by viewModels {
        object : ViewModelProvider.Factory {
            @Suppress("UNCHECKED_CAST")
            override fun <T : ViewModel> create(modelClass: Class<T>): T = AppState((application as SeloApp).backend) as T
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        StartupTimer.activityCreated(savedInstanceState == null)
        state.restored.start()   // begins reading the saved session while the screen is being set up
        enableEdgeToEdge()
        // The opening animation plays when the app is started from its icon. Notifications, job alerts and links go straight
        // to their screen, and so does a restored app.
        val opening = savedInstanceState == null && intent?.action == Intent.ACTION_MAIN && intent?.data == null && intent?.hasExtra("deepLink") != true
        if (!opening) askNotificationPermission()
        val prefs = getSharedPreferences("selo", Context.MODE_PRIVATE)
        if (state.rememberedMsisdn.value == null) {
            state.rememberedMsisdn.value = prefs.getString("msisdn", null)
            state.rememberedName.value = prefs.getString("firstName", null)
            state.rememberedFullName.value = prefs.getString("fullName", null)
            state.rememberedRole.value = prefs.getString("role", null)?.let { r -> runCatching { selo.Nachipa01.data.model.Role.valueOf(r) }.getOrNull() }
            state.pinLockedUntil.value = prefs.getLong("pinLockedUntil", 0L)
        }
        // cart survives restarts (private storage, ids + quantities only; prices and stock are refreshed on restore)
        state.persistCart = { v -> prefs.edit { putString("cart", v) } }
        state.persistForget = { prefs.edit { listOf("msisdn", "firstName", "fullName", "role", "pinLockedUntil", "cart").forEach { remove(it) } } }
        state.restoreCart(prefs.getString("cart", null))
        codeLink(intent)?.let { state.navRequest.value = it }
        // Growth Network invitation (link / install referrer) waiting for sign-up; device id is a risk signal only (hashed on the server).
        selo.Nachipa01.domain.GrowthAttribution.persist = { c, t -> prefs.edit { if (c == null) remove("growthCode") else putString("growthCode", c); if (t == null) remove("growthToken") else putString("growthToken", t) } }
        selo.Nachipa01.domain.GrowthAttribution.code = prefs.getString("growthCode", null)
        selo.Nachipa01.domain.GrowthAttribution.token = prefs.getString("growthToken", null)
        selo.Nachipa01.domain.GrowthAttribution.deviceId = runCatching { android.provider.Settings.Secure.getString(contentResolver, android.provider.Settings.Secure.ANDROID_ID) }.getOrNull()
        sharedMedia(intent)?.let { state.capturedMedia.add(it) }
        // WhatsApp "Buy now" / shared listing links: kept on the phone until a session exists (survives sign-up and restarts).
        state.persistPendingLink = { p -> prefs.edit { if (p == null) remove("pendingLink") else putString("pendingLink", p.encode()) } }
        selo.Nachipa01.domain.PendingLink.decode(prefs.getString("pendingLink", null))?.takeIf { it.fresh() }?.let { state.pendingLink.value = it }
        takeLink(intent)
        checkInstallReferrer(prefs)
        // The launch screen stays up until the first real screen is known (SeloNavHost decides within a fraction of a second),
        // instead of flashing the log in page at someone who is already signed in.
        val root = findViewById<android.view.View>(android.R.id.content)
        root.viewTreeObserver.addOnPreDrawListener(object : android.view.ViewTreeObserver.OnPreDrawListener {
            override fun onPreDraw(): Boolean { if (!state.firstScreenKnown) return false; root.viewTreeObserver.removeOnPreDrawListener(this); return true }
        })
        setContent {
            var splash by remember { mutableStateOf(opening) }
            SeloTheme {
                CompositionLocalProvider(LocalAppState provides state) {
                    val policy by state.updatePolicy.collectAsState()
                    LaunchedEffect(policy) { updates.check(policy) }
                    UpdateGate(policy, BuildConfig.VERSION_CODE.toLong(), updates.ready.value, onUpdate = { updates.openListing() }, onRestart = { updates.restart() }, onLeave = { moveTaskToBack(true) }) {
                    SeloNavHost(onSignedIn = { u -> selo.Nachipa01.domain.GrowthAttribution.clear(); prefs.edit { putString("msisdn", u.msisdn); putString("firstName", u.firstName); putString("fullName", u.fullName); putString("role", u.role.name); putLong("pinLockedUntil", 0L) } })
                    }
                    // Over the app, which restores the session meanwhile. The notification question waits so it doesn't cover the logo.
                    if (splash) selo.Nachipa01.ui.components.SplashScreen { splash = false; askNotificationPermission() }
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        takeLink(intent)
        codeLink(intent)?.let { state.navRequest.value = it }
    }

    private fun takeLink(i: Intent?) {
        selo.Nachipa01.domain.GrowthAttribution.codeFromUrl(i?.data?.toString())?.let { c ->
            selo.Nachipa01.domain.GrowthAttribution.set(c, null)
            if (state.session.value != null) state.navRequest.value = "growth"
            return
        }
        val p = selo.Nachipa01.domain.PendingLink.fromUrl(i?.data?.toString()) ?: return
        state.pendingLink.value = p; state.persistPendingLink(p)
    }

    /** First launch after installing from a "Buy now" web page: the Play Store referrer names the listing to buy. */
    private fun checkInstallReferrer(prefs: android.content.SharedPreferences) {
        if (prefs.getBoolean("referrerChecked", false)) return
        val client = runCatching { com.android.installreferrer.api.InstallReferrerClient.newBuilder(this).build() }.getOrNull() ?: return
        runCatching {
            client.startConnection(object : com.android.installreferrer.api.InstallReferrerStateListener {
                override fun onInstallReferrerSetupFinished(code: Int) {
                    if (code == com.android.installreferrer.api.InstallReferrerClient.InstallReferrerResponse.OK) {
                        val ref = runCatching { client.installReferrer.installReferrer }.getOrNull()
                        selo.Nachipa01.domain.GrowthAttribution.fromReferrer(ref).let { (c, t) -> selo.Nachipa01.domain.GrowthAttribution.set(c, t) }
                        selo.Nachipa01.domain.PendingLink.fromReferrer(ref)?.let { p -> if (state.pendingLink.value == null) { state.pendingLink.value = p; state.persistPendingLink(p) } }
                    }
                    prefs.edit { putBoolean("referrerChecked", true) }
                    runCatching { client.endConnection() }
                }
                override fun onInstallReferrerServiceDisconnected() {}
            })
        }
    }

    private val updateResult: androidx.activity.result.ActivityResultLauncher<androidx.activity.result.IntentSenderRequest> = registerForActivityResult(androidx.activity.result.contract.ActivityResultContracts.StartIntentSenderForResult()) { updates.closed() }
    private val updates: PlayUpdates by lazy { PlayUpdates(this, updateResult) }

    private val notificationPermission = registerForActivityResult(androidx.activity.result.contract.ActivityResultContracts.RequestPermission()) { }

    /** Android 13+: notifications (with sound) are blocked until the person allows them, so ask once on first launch. */
    private fun askNotificationPermission() {
        if (android.os.Build.VERSION.SDK_INT < 33) return
        if (checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) == android.content.pm.PackageManager.PERMISSION_GRANTED) return
        val prefs = getSharedPreferences("selo", Context.MODE_PRIVATE)
        if (prefs.getBoolean("askedNotifications", false)) return
        prefs.edit { putBoolean("askedNotifications", true) }
        notificationPermission.launch(android.Manifest.permission.POST_NOTIFICATIONS)
    }

    /** Delivery-code notifications open the protected code screen: selo://code/{kind}/{id}. */
    private fun codeLink(i: Intent?): String? = i?.getStringExtra("deepLink")?.let { l ->
        if (l.startsWith("selo://seller/bluetick")) return@let "bluetick"
        if (l.startsWith("selo://seller/orders")) { state.sellerTabRequest.value = "orders"; return@let null }
        if (l.startsWith("selo://rider/demand")) { state.riderScreenRequest.value = "demand"; return@let null }
        if (l.startsWith("selo://rider/zones")) { state.riderScreenRequest.value = "zones"; return@let null }
        Regex("^selo://cars/(orders|thread)/([A-Za-z0-9_:-]+)").find(l)?.let { return@let (if (it.groupValues[1] == "orders") "carOrder/" else "carThread/") + it.groupValues[2] }
        Regex("^selo://cars/([A-Za-z0-9_-]+)$").find(l)?.let { return@let if (it.groupValues[1] == "garage") "carGarage" else "car/${it.groupValues[1]}" }
        if (l == "selo://cars") return@let "cars"
        if (l.startsWith("selo://statement")) return@let "statement"
        if (l.startsWith("selo://agency")) return@let if (l.startsWith("selo://agency/sales")) "agencySales" else "agency"
        if (l.startsWith("selo://dealer")) return@let "dealerHome"
        if (l.startsWith("selo://property")) return@let selo.Nachipa01.ui.screens.property.propertyRoute(l)
        if (l == "selo://growth") "growth" else Regex("^selo://code/(parcel|order)/([A-Za-z0-9-]+)").find(l)?.let { "code/${it.groupValues[1]}/${it.groupValues[2]}" } }

    /** Session start/end events feed session-time KPIs and the daily-minutes guardrail. */
    override fun onStart() {
        super.onStart()
        updates.start(); updates.check(state.updatePolicy.value)
        selo.Nachipa01.push.JobAlert.appVisible = true
        if (state.session.value != null) state.tracker.sessionStart(android.os.Build.MODEL, BuildConfig.VERSION_NAME)
    }
    override fun onStop() { updates.stop(); selo.Nachipa01.push.JobAlert.appVisible = false; state.tracker.sessionEnd(); super.onStop() }

    /** selonachipa://listing/{id} or https://selonachipa.com/l/{id} */

    private fun sharedMedia(i: Intent?): Uri? {
        if (i?.action != Intent.ACTION_SEND) return null
        return if (Build.VERSION.SDK_INT >= 33) i.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
        else @Suppress("DEPRECATION") i.getParcelableExtra(Intent.EXTRA_STREAM)
    }
}
