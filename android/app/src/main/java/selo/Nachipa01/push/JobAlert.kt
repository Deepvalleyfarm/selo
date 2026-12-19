package selo.Nachipa01.push

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.app.NotificationCompat
import selo.Nachipa01.MainActivity
import selo.Nachipa01.R

/**
 * New jobs for riders and drivers: the Selo ring (repeating until the rider answers or the offer times out) and a
 * full-screen alert over the lock screen and, when allowed, over other apps.
 */
object JobAlert {
    const val CHANNEL = "rider_jobs"
    private const val NOTIFICATION_ID = 7_731
    /** How long an offer keeps ringing: dispatch moves on to other riders after this. */
    const val RING_MS = 60_000L
    /** True while SeloNaChipa is on screen. */
    @Volatile var appVisible = false

    fun ringUri(ctx: Context): Uri = Uri.parse("android.resource://${ctx.packageName}/${R.raw.selo_ring}")

    fun createChannel(ctx: Context) {
        val ch = NotificationChannel(CHANNEL, "New jobs (Selo ring)", NotificationManager.IMPORTANCE_HIGH).apply {
            description = "Rings when a delivery or trip is offered to you"
            setSound(ringUri(ctx), AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
            enableVibration(true); vibrationPattern = longArrayOf(0, 600, 400, 600, 400, 600)
            lockscreenVisibility = Notification.VISIBILITY_PUBLIC
            setBypassDnd(false)
        }
        ctx.getSystemService(NotificationManager::class.java).createNotificationChannel(ch)
    }

    /** May the alert open over other apps (Android "Display over other apps")? */
    fun canOverlay(ctx: Context) = Settings.canDrawOverlays(ctx)
    /** May the alert fill the screen on a locked phone (Android 14+ asks the rider)? */
    fun canFullScreen(ctx: Context) = Build.VERSION.SDK_INT < 34 || ctx.getSystemService(NotificationManager::class.java).canUseFullScreenIntent()

    fun overlaySettings(ctx: Context) = Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:${ctx.packageName}"))
    fun fullScreenSettings(ctx: Context) =
        if (Build.VERSION.SDK_INT >= 34) Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, Uri.parse("package:${ctx.packageName}"))
        else Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, ctx.packageName)

    fun alertIntent(ctx: Context, title: String, body: String, deepLink: String?) = Intent(ctx, JobAlertActivity::class.java).apply {
        putExtra("title", title); putExtra("body", body); putExtra("deepLink", deepLink)
        flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_NO_USER_ACTION
    }

    fun openJobIntent(ctx: Context, deepLink: String?) = Intent(ctx, MainActivity::class.java).apply {
        putExtra("deepLink", deepLink); flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
    }

    /** Shows the ringing alert. Called from the push service, whether the app is open, in the background or closed. */
    fun show(ctx: Context, title: String, body: String, deepLink: String?) {
        createChannel(ctx)
        // App open: the job pops up on the rider screen, which rings itself; no second alert on top.
        if (appVisible) return
        val full = PendingIntent.getActivity(ctx, 1, alertIntent(ctx, title, body, deepLink), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val open = PendingIntent.getActivity(ctx, 2, openJobIntent(ctx, deepLink), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val n = NotificationCompat.Builder(ctx, CHANNEL).setSmallIcon(R.drawable.ic_launcher_foreground)
            .setContentTitle(title).setContentText(body).setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setCategory(NotificationCompat.CATEGORY_CALL).setPriority(NotificationCompat.PRIORITY_MAX).setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setSound(ringUri(ctx)).setVibrate(longArrayOf(0, 600, 400, 600, 400, 600))
            .setFullScreenIntent(full, true).setContentIntent(open).addAction(0, "View job", open)
            .setAutoCancel(true).setOngoing(true).setTimeoutAfter(RING_MS).build()
        n.flags = n.flags or Notification.FLAG_INSISTENT // the ring repeats until the rider answers
        ctx.getSystemService(NotificationManager::class.java).notify(NOTIFICATION_ID, n)
        // Over other apps too, when the rider allowed it (full-screen alerts only take over a locked or idle screen).
        if (canOverlay(ctx)) runCatching { ctx.startActivity(alertIntent(ctx, title, body, deepLink)) }
    }

    /** Stops the ring and removes the alert (the rider answered, or the job went to someone else). */
    fun dismiss(ctx: Context) {
        ctx.getSystemService(NotificationManager::class.java).cancel(NOTIFICATION_ID)
        JobRing.stop()
    }
}

/** The Selo ring inside the app, while a job offer is on screen. */
object JobRing {
    private var player: MediaPlayer? = null
    private var until = 0L

    fun start(ctx: Context, forMs: Long = JobAlert.RING_MS) {
        until = System.currentTimeMillis() + forMs
        if (player != null) return
        player = runCatching {
            MediaPlayer().apply {
                setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
                setDataSource(ctx, JobAlert.ringUri(ctx)); isLooping = false; prepare()
                setOnCompletionListener { mp -> if (System.currentTimeMillis() < until) { mp.seekTo(0); mp.start() } else stop() }
                start()
            }
        }.getOrNull()
    }

    fun stop() { runCatching { player?.stop(); player?.release() }; player = null; until = 0 }
}
