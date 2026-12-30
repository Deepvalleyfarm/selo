package selo.Nachipa01

import android.os.Process
import android.os.SystemClock
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

/**
 * How long this start took, from the moment Android created the app's process to the first screen that can be used.
 * Shown under Account so anyone can check it on their own phone; nothing is sent anywhere.
 */
object StartupTimer {
    /** Milliseconds, or null when the app was already running in the background (no cold start to measure). */
    var lastMs by mutableStateOf<Long?>(null); private set
    private var cold = false
    private var done = false

    /** From MainActivity.onCreate. A process started earlier (e.g. by a notification) isn't a tap on the icon. */
    fun activityCreated(firstLaunch: Boolean) {
        if (done) return
        cold = firstLaunch && SystemClock.uptimeMillis() - Process.getStartUptimeMillis() < 10_000
        if (!cold) done = true
    }
    fun usable() {
        if (done) return
        done = true
        lastMs = SystemClock.uptimeMillis() - Process.getStartUptimeMillis()
        android.util.Log.i("SeloStartup", "First usable screen in $lastMs ms")
    }
    val label get() = lastMs?.let { "Opened in %.1f s".format(it / 1000f) }
}
