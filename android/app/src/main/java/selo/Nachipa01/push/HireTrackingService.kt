package selo.Nachipa01.push

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.BatteryManager
import android.os.Build
import android.os.IBinder
import android.os.Looper
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import com.google.android.gms.location.LocationCallback
import com.google.android.gms.location.LocationRequest
import com.google.android.gms.location.LocationResult
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONArray
import org.json.JSONObject
import selo.Nachipa01.MainActivity
import selo.Nachipa01.R
import selo.Nachipa01.SeloApp

/**
 * Shares the renter's location during an active car hire they agreed to share (no GPS hardware in the car). A
 * foreground service with a visible "Sharing location for your car hire" notification records a point every minute,
 * keeps up to 2,000 points on the phone while there's no data, and uploads them in batches with their original times.
 * It stops when the server says the hire is over or sharing was turned off, or when the renter taps Stop.
 */
class HireTrackingService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val lock = Mutex()
    private var callback: LocationCallback? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) { prefs(this).edit().remove(KEY_RENTAL).apply(); stopSelf(); return START_NOT_STICKY }
        intent?.getStringExtra(EXTRA_RENTAL)?.let { prefs(this).edit().putString(KEY_RENTAL, it).apply() }
        if (prefs(this).getString(KEY_RENTAL, null) == null) { stopSelf(); return START_NOT_STICKY }
        getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CHANNEL, "Car hire location sharing", NotificationManager.IMPORTANCE_LOW).apply { description = "Shown while your location is shared for a car hire"; setShowBadge(false) })
        val open = PendingIntent.getActivity(this, 5, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val stop = PendingIntent.getService(this, 6, Intent(this, HireTrackingService::class.java).setAction(ACTION_STOP), PendingIntent.FLAG_IMMUTABLE)
        val n: Notification = NotificationCompat.Builder(this, CHANNEL).setSmallIcon(R.drawable.ic_launcher_foreground)
            .setContentTitle("Sharing location for your car hire").setContentText("Only while the hire is active. Tap Stop to stop sharing (the operator is told).")
            .setOngoing(true).setOnlyAlertOnce(true).setContentIntent(open).addAction(0, "Stop", stop).setPriority(NotificationCompat.PRIORITY_LOW).build()
        val ok = runCatching { ServiceCompat.startForeground(this, NOTIFICATION_ID, n, if (Build.VERSION.SDK_INT >= 29) ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION else 0) }.isSuccess
        if (!ok) { stopSelf(); return START_NOT_STICKY }
        if (!RiderOnlineService.hasLocation(this)) { scope.launch { flush(permissionDenied = true) }; return START_STICKY }
        startUpdates(); running = true
        return START_STICKY
    }

    @Suppress("MissingPermission")
    private fun startUpdates() {
        if (callback != null) return
        val req = LocationRequest.Builder(Priority.PRIORITY_BALANCED_POWER_ACCURACY, PING_MS).setMinUpdateIntervalMillis(PING_MS / 2).build()
        val cb = object : LocationCallback() {
            override fun onLocationResult(r: LocationResult) {
                val l = r.lastLocation ?: return
                val battery = (getSystemService(BATTERY_SERVICE) as? BatteryManager)?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)
                scope.launch {
                    lock.withLock { buffer(this@HireTrackingService, JSONObject().put("lat", l.latitude).put("lng", l.longitude).put("ts", l.time)
                        .put("acc", if (l.hasAccuracy()) l.accuracy.toDouble() else JSONObject.NULL).put("speed", if (l.hasSpeed()) l.speed.toDouble() else JSONObject.NULL)
                        .put("battery", battery ?: JSONObject.NULL)) }
                    flush()
                }
            }
        }
        callback = cb
        runCatching { LocationServices.getFusedLocationProviderClient(this).requestLocationUpdates(req, cb, Looper.getMainLooper()) }
    }

    /** Upload everything buffered; keep it if there's no connection. The server can tell the phone to stop. */
    private suspend fun flush(permissionDenied: Boolean = false) = lock.withLock {
        val p = prefs(this)
        val id = p.getString(KEY_RENTAL, null) ?: return@withLock
        val buf = JSONArray(p.getString(KEY_BUF, "[]"))
        val pts = (0 until buf.length()).map { i -> buf.getJSONObject(i).let { o -> o.keys().asSequence().associateWith { k -> o.get(k).takeIf { it != JSONObject.NULL } } } }
        val backend = (application as SeloApp).backend
        val res = runCatching { backend.auto("hire_track", buildMap { put("id", id); put("points", pts); if (permissionDenied) put("permission", "denied") }) }.getOrNull() ?: return@withLock
        p.edit().putString(KEY_BUF, "[]").apply()
        if (res["stop"] == true) { p.edit().remove(KEY_RENTAL).apply(); stopSelf() }
    }

    override fun onDestroy() {
        callback?.let { cb -> runCatching { LocationServices.getFusedLocationProviderClient(this).removeLocationUpdates(cb) } }
        callback = null; running = false; scope.cancel()
        super.onDestroy()
    }

    companion object {
        private const val CHANNEL = "hire_tracking"
        private const val NOTIFICATION_ID = 7_741
        private const val ACTION_STOP = "selo.hire.STOP_TRACKING"
        private const val EXTRA_RENTAL = "rental"
        private const val KEY_RENTAL = "rental"
        private const val KEY_BUF = "buffer"
        private const val MAX_BUFFER = 2_000
        const val PING_MS = 60_000L
        @Volatile var running = false
        private fun prefs(ctx: Context) = ctx.getSharedPreferences("hire_tracking", Context.MODE_PRIVATE)
        private fun buffer(ctx: Context, o: JSONObject) {
            val p = prefs(ctx)
            val a = JSONArray(p.getString(KEY_BUF, "[]")); a.put(o)
            val trimmed = if (a.length() > MAX_BUFFER) JSONArray((a.length() - MAX_BUFFER until a.length()).map { a.get(it) }) else a
            p.edit().putString(KEY_BUF, trimmed.toString()).apply()
        }
        fun activeRental(ctx: Context): String? = prefs(ctx).getString(KEY_RENTAL, null)
        fun start(ctx: Context, rentalId: String) { runCatching { ContextCompat.startForegroundService(ctx, Intent(ctx, HireTrackingService::class.java).putExtra(EXTRA_RENTAL, rentalId)) } }
        fun stop(ctx: Context) { runCatching { ctx.startService(Intent(ctx, HireTrackingService::class.java).setAction(ACTION_STOP)) } }
    }
}
