package selo.Nachipa01.ui.components

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Chat
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.Share
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import selo.Nachipa01.ui.LocalAppState

/**
 * Selo Escrow payment link for any listing: WhatsApp, Facebook or copy. The link opens the product as posted (photos or
 * video, price, sizes, colours, location) and a checkout that needs no app: the buyer confirms their number by SMS,
 * pays by mobile money, and the money is held until delivery. Every share is tracked (clicks, orders) to whoever shared it.
 */
@Composable
fun EscrowShareButtons(listingId: String, fallbackText: () -> String, onShared: (String) -> Unit = {}) {
    val app = LocalAppState.current
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf<String?>(null) }
    fun go(channel: String) = scope.launch {
        busy = channel
        val (url, text) = runCatching { app.backend.createShareLink(listingId, channel) }.getOrElse { "" to fallbackText() }
        busy = null
        when (channel) {
            "whatsapp" -> {
                val send = { pkg: String -> ctx.startActivity(Intent(Intent.ACTION_SEND).apply { type = "text/plain"; putExtra(Intent.EXTRA_TEXT, text); setPackage(pkg) }) }
                runCatching { send("com.whatsapp") }.recoverCatching { send("com.whatsapp.w4b") }
                    .onFailure { ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://wa.me/?text=" + Uri.encode(text)))) }
            }
            "facebook" -> runCatching { ctx.startActivity(Intent(Intent.ACTION_SEND).apply { type = "text/plain"; putExtra(Intent.EXTRA_TEXT, text); setPackage("com.facebook.katana") }) }
                .onFailure { ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://www.facebook.com/sharer/sharer.php?u=" + Uri.encode(url.ifBlank { text })))) }
            else -> { (ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(ClipData.newPlainText("Selo Escrow link", text)); app.ok("Payment link copied") }
        }
        onShared(channel)
    }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Button({ go("whatsapp") }, Modifier.fillMaxWidth().heightIn(min = 48.dp), enabled = busy == null, shape = RoundedCornerShape(50), colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF25D366))) {
            Icon(Icons.AutoMirrored.Outlined.Chat, null); Text("  Share on WhatsApp", fontWeight = FontWeight.ExtraBold)
        }
        Button({ go("facebook") }, Modifier.fillMaxWidth().heightIn(min = 48.dp), enabled = busy == null, shape = RoundedCornerShape(50), colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF1877F2))) {
            Icon(Icons.Outlined.Share, null); Text("  Share on Facebook", fontWeight = FontWeight.ExtraBold)
        }
        OutlinedButton({ go("other") }, Modifier.fillMaxWidth().heightIn(min = 48.dp), enabled = busy == null, shape = RoundedCornerShape(50)) {
            Icon(Icons.Outlined.ContentCopy, null); Text("  Copy payment link")
        }
        Text("🛡️ Selo Escrow: buyers pay by mobile money, even without the app. The money is held, paid to you when our rider collects the order, and the rider is paid when the buyer confirms delivery with their code.",
            style = MaterialTheme.typography.bodySmall)
    }
}
