package selo.Nachipa01.push

import android.Manifest
import android.app.NotificationManager
import android.content.Intent
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import selo.Nachipa01.SeloApp

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = SeloApp::class)
class RiderOnlineServiceTest {
    @Test fun runsInTheForegroundWhileOnlineAndStopsOnGoOffline() {
        val app = ApplicationProvider.getApplicationContext<SeloApp>()
        shadowOf(app).grantPermissions(Manifest.permission.ACCESS_FINE_LOCATION)
        val c = Robolectric.buildService(RiderOnlineService::class.java, Intent(app, RiderOnlineService::class.java)).create()
        val svc = c.get()
        assertEquals(android.app.Service.START_STICKY, svc.onStartCommand(Intent(app, RiderOnlineService::class.java), 0, 1))
        assertTrue(RiderOnlineService.running)
        val n = shadowOf(svc).lastForegroundNotification
        assertEquals("You're online", shadowOf(n).contentTitle)
        assertEquals(RiderOnlineService.CHANNEL, n.channelId)
        assertTrue(app.getSystemService(NotificationManager::class.java).getNotificationChannel(RiderOnlineService.CHANNEL) != null)
        svc.onStartCommand(Intent(app, RiderOnlineService::class.java).setAction("selo.rider.STOP_ONLINE"), 0, 2)
        assertTrue(shadowOf(svc).isStoppedBySelf)
        c.destroy()
        assertFalse(RiderOnlineService.running)
    }

    @Test fun withoutLocationPermissionItDoesNotStart() {
        val app = ApplicationProvider.getApplicationContext<SeloApp>()
        shadowOf(app).denyPermissions(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)
        RiderOnlineService.start(app)
        assertEquals(null, shadowOf(app).nextStartedService)
    }
}
