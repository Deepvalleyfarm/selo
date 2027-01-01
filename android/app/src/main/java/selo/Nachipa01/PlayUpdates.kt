package selo.Nachipa01

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.util.Log
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.IntentSenderRequest
import androidx.compose.runtime.mutableStateOf
import androidx.core.content.edit
import androidx.core.net.toUri
import com.google.android.play.core.appupdate.AppUpdateInfo
import com.google.android.play.core.appupdate.AppUpdateManagerFactory
import com.google.android.play.core.appupdate.AppUpdateOptions
import com.google.android.play.core.install.InstallStateUpdatedListener
import com.google.android.play.core.install.model.AppUpdateType
import com.google.android.play.core.install.model.InstallStatus
import com.google.android.play.core.install.model.UpdateAvailability
import selo.Nachipa01.domain.AppUpdates
import selo.Nachipa01.domain.PlayUpdate
import selo.Nachipa01.domain.PlayUpdateMode
import selo.Nachipa01.domain.UpdatePolicy

/**
 * Google Play in-app updates. On a phone where the app didn't come from Play (an APK shared directly), without the
 * Play Store or offline, Play answers with an error: that is ignored and the app carries on.
 */
class PlayUpdates(private val activity: Activity, private val launcher: ActivityResultLauncher<IntentSenderRequest>) {
    private val manager = runCatching { AppUpdateManagerFactory.create(activity.applicationContext) }.getOrNull()
    private val prefs = activity.getSharedPreferences("selo_updates", Context.MODE_PRIVATE)
    /** A flexible update is downloaded and waits for a restart. */
    val ready = mutableStateOf(false)
    private var showing = false

    private val listener = InstallStateUpdatedListener { s -> if (s.installStatus() == InstallStatus.DOWNLOADED) ready.value = true }

    fun start() { manager?.registerListener(listener) }
    fun stop() { manager?.unregisterListener(listener) }

    /** Called when the app comes to the front and when the server setting changes. */
    fun check(policy: UpdatePolicy) {
        manager?.appUpdateInfo?.addOnSuccessListener { info ->
            if (info.installStatus() == InstallStatus.DOWNLOADED) { ready.value = true; return@addOnSuccessListener }
            // A full-screen update that was interrupted (app closed, phone locked) carries on.
            if (info.updateAvailability() == UpdateAvailability.DEVELOPER_TRIGGERED_UPDATE_IN_PROGRESS) {
                if (info.isUpdateTypeAllowed(AppUpdateType.IMMEDIATE)) launch(info, AppUpdateType.IMMEDIATE)
                return@addOnSuccessListener
            }
            val p = PlayUpdate(info.updateAvailability() == UpdateAvailability.UPDATE_AVAILABLE, info.availableVersionCode(), info.updatePriority(),
                info.isUpdateTypeAllowed(AppUpdateType.FLEXIBLE), info.isUpdateTypeAllowed(AppUpdateType.IMMEDIATE))
            when (AppUpdates.mode(BuildConfig.VERSION_CODE.toLong(), p, policy, prefs.getInt("askedVersion", 0), prefs.getLong("askedAt", 0L), System.currentTimeMillis())) {
                PlayUpdateMode.IMMEDIATE -> launch(info, AppUpdateType.IMMEDIATE)
                PlayUpdateMode.FLEXIBLE -> {
                    prefs.edit { putInt("askedVersion", p.versionCode); putLong("askedAt", System.currentTimeMillis()) }
                    launch(info, AppUpdateType.FLEXIBLE)
                }
                PlayUpdateMode.NONE -> Unit
            }
        }?.addOnFailureListener { Log.i("PlayUpdates", "no Play update check: ${it.message}") }
    }

    private fun launch(info: AppUpdateInfo, type: Int) {
        if (showing) return
        showing = runCatching { manager?.startUpdateFlowForResult(info, launcher, AppUpdateOptions.newBuilder(type).build()) == true }.getOrDefault(false)
    }

    /** Play's own screen closed (updated, "not now" or failed). */
    fun closed() { showing = false }

    fun restart() { ready.value = false; manager?.completeUpdate() }

    /** The Play listing, in the Play app when there is one, otherwise in the browser. */
    fun openListing() {
        val play = Intent(Intent.ACTION_VIEW, AppUpdates.PLAY_APP.toUri()).setPackage("com.android.vending")
        runCatching { activity.startActivity(play) }.onFailure { runCatching { activity.startActivity(Intent(Intent.ACTION_VIEW, AppUpdates.PLAY_PAGE.toUri())) } }
    }
}
