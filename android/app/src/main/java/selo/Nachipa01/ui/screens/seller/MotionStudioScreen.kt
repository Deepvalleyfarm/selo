package selo.Nachipa01.ui.screens.seller

import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.PlayerView
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.components.*
import selo.Nachipa01.ui.theme.Selo

/**
 * Motion Studio: turns a listing's photos and video into an animated lifestyle ad — camera moves (dolly, arc, orbit,
 * crane…), effects (flames, embers, smoke, splash…), a new background or lifestyle scene, transitions, look and text.
 * The server does all the work (motion_* callables); this screen only collects choices and shows the result.
 */
@Suppress("UNCHECKED_CAST") private fun Any?.m(): Map<String, Any?> = (this as? Map<String, Any?>) ?: emptyMap()
@Suppress("UNCHECKED_CAST") private fun Any?.l(): List<Map<String, Any?>> = (this as? List<Map<String, Any?>>) ?: emptyList()
private fun Any?.s() = this?.toString() ?: ""
private val SWATCHES = listOf("#B3121F", "#0B6B3A", "#1E3A8A", "#111827", "#F59E0B", "#7C3AED", "#FFFFFF")

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun MotionStudioScreen(listingId: String, title: String, priceText: String, onBack: () -> Unit) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    var cat by remember { mutableStateOf<Map<String, Any?>?>(null) }
    var scene by remember { mutableStateOf("original") }; var colour by remember { mutableStateOf("#B3121F") }; var custom by remember { mutableStateOf("") }
    var lifestyle by remember { mutableStateOf(false) }; var camera by remember { mutableStateOf("dolly_in") }
    var effects by remember { mutableStateOf(listOf<String>()) }; var transition by remember { mutableStateOf("flash") }; var look by remember { mutableStateOf("vivid") }
    var aspect by remember { mutableStateOf("9:16") }; var seconds by remember { mutableFloatStateOf(12f) }
    var generative by remember { mutableStateOf(true) }; var voice by remember { mutableStateOf(false) }
    var headline by remember { mutableStateOf("") }; var tagline by remember { mutableStateOf("") }; var cta by remember { mutableStateOf("") }
    var details by remember { mutableStateOf("") }; var price by remember { mutableStateOf(priceText) }; var brandColour by remember { mutableStateOf("#F59E0B") }
    var job by remember { mutableStateOf<Map<String, Any?>?>(null) }; var busy by remember { mutableStateOf(false) }; var error by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(Unit) { cat = runCatching { app.backend.motion("motion_catalogue").m() }.getOrElse { error = it.message; emptyMap() } }
    val jobId = job?.get("id").s()
    LaunchedEffect(jobId) {
        while (jobId.isNotEmpty() && job?.get("status") == "processing") {
            delay(5000)
            runCatching { app.backend.motion("motion_status", mapOf("jobId" to jobId)).m() }.onSuccess { job = it }
        }
    }

    fun generate() {
        busy = true; error = null
        scope.launch {
            runCatching {
                val opts = mapOf("aspect" to aspect, "durationSec" to seconds.toInt(), "defaultCamera" to camera, "effects" to effects, "transition" to transition, "look" to look,
                    "lifestyle" to lifestyle, "generative" to generative, "voiceover" to voice, "background" to mapOf("scene" to scene, "colour" to colour, "custom" to custom),
                    "text" to mapOf("headline" to headline, "subheadline" to tagline, "cta" to cta, "details" to details, "price" to price, "brandColour" to brandColour, "brand" to ""))
                val id = app.backend.motion("motion_create", mapOf("listingId" to listingId, "options" to opts))["jobId"].s()
                job = app.backend.motion("motion_status", mapOf("jobId" to id)).m()
            }.onFailure { error = it.message }
            busy = false
        }
    }

    Column(Modifier.fillMaxSize().background(Selo.Surface)) {
        SeloHeader("Motion Studio", title.ifBlank { "Animated ad" }, onBack = onBack)
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(14.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            Text("Turn your photos and video into a moving advert: the camera glides around your product while effects play — like a poster that comes alive.", color = Selo.Mute, fontSize = 13.sp)
            error?.let { Text(it, color = Selo.Red, fontSize = 13.sp) }
            val c = cat
            if (c == null) { CircularProgressIndicator(color = Selo.Red); return@Column }

            val result = job?.get("result").m()
            if (job != null) SeloCard {
                val status = job?.get("status").s()
                Text(when (status) { "ready" -> "Your ad is ready"; "failed" -> "We couldn't make this ad"; else -> "Making your ad… ${job?.get("progress").s()}%" }, fontWeight = FontWeight.Bold)
                if (status == "processing") { LinearProgressIndicator(progress = { ((job?.get("progress") as? Number)?.toFloat() ?: 0f) / 100f }, Modifier.fillMaxWidth().padding(vertical = 6.dp), color = Selo.Red)
                    Text("AI video takes 2–6 minutes. You can leave this screen; we'll notify you.", color = Selo.Mute, fontSize = 12.sp) }
                job?.get("notes").let { (it as? List<*>)?.forEach { n -> Text("• ${n.s()}", color = Selo.AmberDark, fontSize = 12.sp) } }
                job?.get("error")?.let { Text(it.s(), color = Selo.Red, fontSize = 12.sp) }
                if (status == "ready" && result["videoUrl"] != null) {
                    AdPlayer(result["videoUrl"].s(), Modifier.fillMaxWidth().aspectRatio(if (aspect == "16:9") 16 / 9f else if (aspect == "1:1") 1f else 9 / 16f).padding(vertical = 8.dp))
                    PrimaryButton("Use on my listing", color = Selo.Green) {
                        scope.launch { runCatching { app.backend.motion("motion_apply", mapOf("jobId" to jobId, "apply" to true)) }.onSuccess { error = null; app.ok("Your animated ad is now on the listing") }.onFailure { error = it.message } } }
                    val ctx = LocalContext.current
                    OutlineButton("Share video link") { ctx.startActivity(android.content.Intent.createChooser(android.content.Intent(android.content.Intent.ACTION_SEND).setType("text/plain")
                        .putExtra(android.content.Intent.EXTRA_TEXT, "$title on SeloNaChipa: ${result["videoUrl"].s()}"), "Share your ad")) }
                }
            }

            Section("Background") {
                Chips(c["scenes"].l(), scene) { scene = it }
                if (c["scenes"].l().firstOrNull { it["id"] == scene }?.get("colour") == true) Swatches(colour) { colour = it }
                if (scene == "custom") SeloField("Describe the background", custom, { custom = it.take(300) }, singleLine = false, placeholder = "e.g. a family braai in a sunny Lusaka garden")
                Toggle("Add AI lifestyle shots (your product being used)", lifestyle) { lifestyle = it }
            }
            Section("Camera move") { Chips(c["cameraMoves"].l(), camera) { camera = it } }
            Section("Effects (up to 4)") {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    c["effects"].l().forEach { e -> val id = e["id"].s()
                        SeloChip(e["label"].s(), id in effects) { effects = if (id in effects) effects - id else if (effects.size < 4) effects + id else effects } }
                }
            }
            Section("Transition between shots") { Chips(c["transitions"].l(), transition) { transition = it } }
            Section("Colour look") { Chips(c["looks"].l(), look) { look = it } }
            Section("Format & length") {
                Chips(c["aspects"].l().map { it + ("label" to it["id"]) }, aspect) { aspect = it }
                Text("${seconds.toInt()} seconds", fontWeight = FontWeight.SemiBold); Slider(seconds, { seconds = it }, valueRange = 6f..30f, steps = 23)
            }
            Section("Text on the ad") {
                Text("Leave empty and AI writes it from your product.", color = Selo.Mute, fontSize = 12.sp)
                SeloField("Headline", headline, { headline = it.take(40) }, placeholder = "e.g. Crispy goodness")
                SeloField("Tagline", tagline, { tagline = it.take(60) })
                SeloField("Call to action", cta, { cta = it.take(40) }, placeholder = "e.g. Order today on SeloNaChipa")
                SeloField("Details line (location, phone)", details, { details = it.take(80) })
                SeloField("Price badge", price, { price = it.take(20) })
                Text("Brand colour", fontWeight = FontWeight.SemiBold, fontSize = 13.sp); Swatches(brandColour) { brandColour = it }
            }
            Toggle("AI motion (real camera moves, effects and backgrounds)", generative) { generative = it }
            Toggle("AI voiceover", voice) { voice = it }
            PrimaryButton(if (job?.get("status") == "processing") "Making your ad…" else "Generate animated ad", loading = busy, enabled = !busy && job?.get("status") != "processing") { generate() }
            Text("Your original photos and video stay as they are until you choose \"Use on my listing\". AI-made ads are labelled.", color = Selo.Mute, fontSize = 11.sp)
        }
    }
}

@Composable private fun Section(title: String, content: @Composable ColumnScope.() -> Unit) = SeloCard {
    Text(title, fontWeight = FontWeight.Bold, fontSize = 15.sp); Spacer(Modifier.height(6.dp)); content()
}

@OptIn(ExperimentalLayoutApi::class)
@Composable private fun Chips(items: List<Map<String, Any?>>, selected: String, onPick: (String) -> Unit) =
    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        items.forEach { SeloChip(it["label"].s(), selected == it["id"]) { onPick(it["id"].s()) } }
    }

@Composable private fun Swatches(selected: String, onPick: (String) -> Unit) = Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(vertical = 6.dp)) {
    SWATCHES.forEach { h ->
        Box(Modifier.size(32.dp).background(Color(android.graphics.Color.parseColor(h)), CircleShape)
            .border(if (h == selected) 3.dp else 1.dp, if (h == selected) Selo.Ink else Selo.Line, CircleShape).clickable { onPick(h) }.semantics { contentDescription = "Colour $h" })
    }
}

@Composable private fun Toggle(label: String, on: Boolean, set: (Boolean) -> Unit) = Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth().clickable { set(!on) }) {
    Switch(on, set); Spacer(Modifier.width(10.dp)); Text(label, fontSize = 13.sp, modifier = Modifier.weight(1f))
}

@Composable private fun AdPlayer(url: String, modifier: Modifier) {
    val ctx = LocalContext.current
    val player = remember(url) { ExoPlayer.Builder(ctx).build().apply { setMediaItem(MediaItem.fromUri(Uri.parse(url))); repeatMode = Player.REPEAT_MODE_ONE; prepare(); playWhenReady = true } }
    DisposableEffect(player) { onDispose { player.release() } }
    AndroidView({ PlayerView(it).apply { this.player = player } }, modifier.background(Color.Black, RoundedCornerShape(12.dp)))
}
