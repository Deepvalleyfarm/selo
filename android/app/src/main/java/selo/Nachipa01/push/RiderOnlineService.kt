package selo.Nachipa01.push

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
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
import selo.Nachipa01.MainActivity
import selo.Nachipa01.R
import selo.Nachipa01.SeloApp

/**
 * Keeps a rider or driver online while SeloNaChipa is minimised or another app is in front: a foreground service with
 * a "You're online" notification that sends the rider's location every 30 seconds, so nearby jobs keep being matched
 * to them. It runs from Go online until Go offline (or while a job is in progress); job offers arrive as ringing
 * full-screen alerts (JobAlert) whatever app is open.
 */
class RiderOnlineService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var callback: LocationCallback? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) { stopSelf(); return START_NOT_STICKY }
        createChannel(this)
        val open = PendingIntent.getActivity(this, 3, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val n: Notification = NotificationCompat.Builder(this, CHANNEL).setSmallIcon(R.drawable.ic_launcher_foreground)
            .setContentTitle("You're online").setContentText("Receiving delivery and trip requests. Open SeloNaChipa and tap Go offline to stop.")
            .setOngoing(true).setOnlyAlertOnce(true).setCategory(NotificationCompat.CATEGORY_SERVICE).setContentIntent(open)
            .setPriority(NotificationCompat.PRIORITY_LOW).build()
        val started = runCatching {
            ServiceCompat.startForeground(this, NOTIFICATION_ID, n, if (Build.VERSION.SDK_INT >= 29) ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION else 0)
        }.isSuccess
        if (!started || !hasLocation(this)) { stopSelf(); return START_NOT_STICKY }
        startUpdates()
        running = true
        return START_STICKY // Android restarts it if it has to stop it for memory
    }

    @Suppress("MissingPermission")
    private fun startUpdates() {
        if (callback != null) return
        val client = LocationServices.getFusedLocationProviderClient(this)
        val req = LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, PING_MS).setMinUpdateIntervalMillis(PING_MS / 2).build()
        val cb = object : LocationCallback() {
            override fun onLocationResult(r: LocationResult) {
                val l = r.lastLocation ?: return
                val backend = (application as SeloApp).backend
                scope.launch { runCatching { backend.pingLocation(l.latitude, l.longitude, if (l.hasAccuracy()) l.accuracy else null) } }
            }
        }
        callback = cb
        runCatching { client.requestLocationUpdates(req, cb, Looper.getMainLooper()) }
    }

    override fun onDestroy() {
        callback?.let { cb -> runCatching { LocationServices.getFusedLocationProviderClient(this).removeLocationUpdates(cb) } }
        callback = null; running = false; scope.cancel()
        super.onDestroy()
    }

    companion object {
        const val CHANNEL = "rider_online"
        private const val NOTIFICATION_ID = 7_732
        private const val ACTION_STOP = "selo.rider.STOP_ONLINE"
        const val PING_MS = 30_000L
        @Volatile var running = false

        fun hasLocation(ctx: Context) = ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
            ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED

        fun createChannel(ctx: Context) = ctx.getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CHANNEL, "Online status", NotificationManager.IMPORTANCE_LOW).apply { description = "Shown while you're online for deliveries and trips"; setShowBadge(false) })

        /** Online (or on a job): keep running in the background. Called from the rider screen while it's open. */
        fun start(ctx: Context) {
            if (running || !hasLocation(ctx)) return
            runCatching { ContextCompat.startForegroundService(ctx, Intent(ctx, RiderOnlineService::class.java)) }
        }

        fun stop(ctx: Context) {
            if (!running) return
            runCatching { ctx.startService(Intent(ctx, RiderOnlineService::class.java).setAction(ACTION_STOP)) }
        }
    }
}
