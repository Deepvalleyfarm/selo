package selo.Nachipa01.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.SystemUpdate
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import selo.Nachipa01.domain.UpdatePolicy
import selo.Nachipa01.ui.components.BigBadge
import selo.Nachipa01.ui.components.PrimaryButton
import selo.Nachipa01.ui.theme.Selo

/**
 * Sits around the whole app. A version that is no longer supported sees only the update screen; the app underneath
 * keeps its place, so nothing is lost if the limit is lifted or the phone goes offline.
 */
@Composable
fun UpdateGate(policy: UpdatePolicy, installed: Long, updateReady: Boolean, onUpdate: () -> Unit, onRestart: () -> Unit, onLeave: () -> Unit, content: @Composable () -> Unit) {
    val blocked = policy.blocks(installed)
    Box(Modifier.fillMaxSize()) {
        Box(if (blocked) Modifier.fillMaxSize().clearAndSetSemantics { } else Modifier.fillMaxSize()) { content() }
        if (blocked) UpdateRequiredScreen(policy.message, onUpdate, onLeave)
        else if (updateReady) UpdateReadyBar(Modifier.align(Alignment.BottomCenter), onRestart)
    }
}

@Composable
fun UpdateRequiredScreen(message: String?, onUpdate: () -> Unit, onLeave: () -> Unit) {
    BackHandler(onBack = onLeave)
    // Touches stop here instead of reaching the screen underneath.
    Box(Modifier.fillMaxSize().background(Selo.Surface).pointerInput(Unit) { awaitPointerEventScope { while (true) awaitPointerEvent().changes.forEach { it.consume() } } }
        .windowInsetsPadding(WindowInsets.safeDrawing), contentAlignment = Alignment.Center) {
        Column(Modifier.widthIn(max = 480.dp).verticalScroll(rememberScrollState()).padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(14.dp)) {
            BigBadge(Icons.Outlined.SystemUpdate, Selo.Red, Color(0xFFFDECEF), 70.dp)
            Text("Update SeloNaChipa to continue", fontWeight = FontWeight.ExtraBold, fontSize = 20.sp, textAlign = TextAlign.Center, modifier = Modifier.semantics { heading() })
            Text(message ?: "This version is no longer supported. Your account, orders and money are safe.", color = Selo.Mute, textAlign = TextAlign.Center)
            PrimaryButton("Update on Google Play", onClick = onUpdate)
        }
    }
}

/** A normal update finished downloading in the background. */
@Composable
private fun UpdateReadyBar(modifier: Modifier, onRestart: () -> Unit) {
    Row(modifier.windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom + WindowInsetsSides.Horizontal)).padding(start = 12.dp, end = 12.dp, bottom = 72.dp).fillMaxWidth()
        .background(Color(0xFF1A1A24), RoundedCornerShape(14.dp)).padding(start = 16.dp, end = 6.dp, top = 4.dp, bottom = 4.dp).semantics { liveRegion = LiveRegionMode.Polite },
        verticalAlignment = Alignment.CenterVertically) {
        Text("Update downloaded", color = Color.White, modifier = Modifier.weight(1f))
        TextButton(onClick = onRestart) { Text("Restart", color = Color.White, fontWeight = FontWeight.Bold) }
    }
}
