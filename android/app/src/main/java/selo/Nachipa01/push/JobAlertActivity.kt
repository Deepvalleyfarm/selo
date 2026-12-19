package selo.Nachipa01.push

import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.TwoWheeler
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import selo.Nachipa01.ui.theme.Selo
import selo.Nachipa01.ui.theme.SeloTheme

/** The full-screen job alert: over the lock screen (and other apps when allowed), ringing until the rider answers. */
class JobAlertActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setShowWhenLocked(true); setTurnScreenOn(true)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        render()
    }

    override fun onNewIntent(intent: android.content.Intent) { super.onNewIntent(intent); setIntent(intent); render() }

    private fun render() {
        val title = intent.getStringExtra("title") ?: "New job"
        val body = intent.getStringExtra("body") ?: ""
        val link = intent.getStringExtra("deepLink")
        setContent { SeloTheme { JobAlertScreen(title, body,
            onView = { JobAlert.dismiss(this); startActivity(JobAlert.openJobIntent(this, link)); finish() },
            onLater = { JobAlert.dismiss(this); finish() },
            onTimeout = { finish() }) } }
    }
}

@Composable
fun JobAlertScreen(title: String, body: String, onView: () -> Unit, onLater: () -> Unit, onTimeout: () -> Unit = {}) {
    LaunchedEffect(Unit) { delay(JobAlert.RING_MS); onTimeout() }
    Box(Modifier.fillMaxSize().background(Selo.Red).padding(24.dp), contentAlignment = Alignment.Center) {
        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(14.dp)) {
            Box(Modifier.size(96.dp).background(Color.White, CircleShape), contentAlignment = Alignment.Center) {
                Icon(Icons.Outlined.TwoWheeler, null, tint = Selo.Red, modifier = Modifier.size(56.dp))
            }
            Text("SeloNaChipa", color = Color.White.copy(alpha = .85f), fontSize = 14.sp, fontWeight = FontWeight.Bold)
            Text(title, color = Color.White, fontSize = 28.sp, fontWeight = FontWeight.Black, textAlign = TextAlign.Center)
            Text(body, color = Color.White, fontSize = 17.sp, textAlign = TextAlign.Center)
            Spacer(Modifier.height(18.dp))
            Button(onView, Modifier.fillMaxWidth().height(60.dp), shape = RoundedCornerShape(30.dp),
                colors = ButtonDefaults.buttonColors(containerColor = Color.White, contentColor = Selo.Red)) {
                Text("View job", fontSize = 20.sp, fontWeight = FontWeight.ExtraBold)
            }
            OutlinedButton(onLater, Modifier.fillMaxWidth().height(52.dp), shape = RoundedCornerShape(26.dp),
                colors = ButtonDefaults.outlinedButtonColors(contentColor = Color.White)) { Text("Not now", fontSize = 16.sp, fontWeight = FontWeight.Bold) }
            Text("Other riders nearby get this job too. The first to accept takes it.", color = Color.White.copy(alpha = .8f), fontSize = 12.sp, textAlign = TextAlign.Center)
        }
    }
}
