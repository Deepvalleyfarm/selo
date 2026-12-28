package selo.Nachipa01.ui.screens.seller

import android.net.Uri
import androidx.annotation.OptIn
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.PlayerView
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.components.*
import selo.Nachipa01.ui.theme.Selo

/**
 * Realistic AI ad (cloud Motion Studio) from the listing's own photos and video: how it looks like it was taken (studio,
 * phone video like a real customer, editorial, film…), the light, the setting (including worn-by-a-model for adult
 * fashion), the camera move, and a choice of stills before any video is made. The product always stays the one in the
 * seller's photos. Nothing is posted until the seller taps "Use on my listing".
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun RealisticAdScreen(listingId: String, onBack: () -> Unit) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    var cat by remember { mutableStateOf<Map<*, *>?>(null) }
    var err by remember { mutableStateOf<String?>(null) }
    var capture by remember { mutableStateOf("phone_ugc") }
    var lighting by remember { mutableStateOf("auto") }
    var scene by remember { mutableStateOf("original") }
    var camera by remember { mutableStateOf("dolly_in") }
    var aspect by remember { mutableStateOf("9:16") }
    var variations by remember { mutableIntStateOf(2) }
    var headline by remember { mutableStateOf("") }
    var cta by remember { mutableStateOf("Order now") }
    var jobId by remember { mutableStateOf<String?>(null) }
    var job by remember { mutableStateOf<Map<*, *>?>(null) }
    var busy by remember { mutableStateOf(false) }
    var msg by remember { mutableStateOf<String?>(null) }
    val picks = remember { mutableStateMapOf<Int, Int>() }

    LaunchedEffect(Unit) { runCatching { app.backend.motion("motion_catalogue") }.onSuccess { cat = it }.onFailure { err = it.message } }
    LaunchedEffect(jobId) {
        val id = jobId ?: return@LaunchedEffect
        var misses = 0 // a dropped connection must not leave the progress bar standing still for good
        while (true) {
            val j = runCatching { app.backend.motion("motion_status", mapOf("jobId" to id)) }.getOrNull()
            if (j != null) job = j
            misses = if (j == null) misses + 1 else 0
            if (misses >= 12) { job = null; msg = "We lost the connection. Your work continues; open this screen again to see it."; break }
            if (j != null && j["status"] != "processing") break
            delay(5000)
        }
    }
    fun opts(key: String) = (cat?.get(key) as? List<*>).orEmpty().mapNotNull { it as? Map<*, *> }

    Column(Modifier.fillMaxSize().background(Selo.Surface)) {
        Row(Modifier.fillMaxWidth().background(Color.White).padding(8.dp), verticalAlignment = Alignment.CenterVertically) {
            IconButton(onBack) { Icon(Icons.AutoMirrored.Outlined.ArrowBack, "Back") }
            Column { Text("Realistic AI ad", fontWeight = FontWeight.ExtraBold, fontSize = 17.sp); Text("From your own photos and video · your product stays exactly as it is", fontSize = 12.sp, color = Selo.Mute) }
        }
        if (cat == null) { Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { if (err != null) Text(err!!, color = Selo.Mute) else CircularProgressIndicator(color = Selo.Red) }; return@Column }
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(14.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            msg?.let { Text(it, fontSize = 13.sp, modifier = Modifier.fillMaxWidth().background(Selo.RedTint, RoundedCornerShape(10.dp)).padding(10.dp)) }
            val j = job
            when (j?.get("status")) {
                "processing" -> SeloCard {
                    H("Making your ad…"); LinearProgressIndicator({ ((j["progress"] as? Number)?.toFloat() ?: 0f) / 100f }, Modifier.fillMaxWidth(), color = Selo.Red)
                    Sub("Pictures first, then video. You can leave this screen; we'll notify you.")
                }
                "choose" -> SeloCard {
                    H("Pick your favourite picture")
                    Sub("Video is made only from the pictures you pick.")
                    (j["shots"] as? List<*>).orEmpty().mapNotNull { it as? Map<*, *> }.filter { (it["styledOptions"] as? List<*>).orEmpty().size > 1 }.forEach { s ->
                        val idx = (s["index"] as Number).toInt()
                        Text("Shot ${idx + 1}", fontWeight = FontWeight.Bold)
                        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            (s["styledOptions"] as List<*>).forEachIndexed { k, u ->
                                val on = (picks[idx] ?: 0) == k
                                coil3.compose.AsyncImage(u.toString(), "Option ${k + 1}", Modifier.size(120.dp, 160.dp).clip(RoundedCornerShape(12.dp))
                                    .border(if (on) 3.dp else 1.dp, if (on) Selo.Red else Selo.Line, RoundedCornerShape(12.dp)).clickable { picks[idx] = k }, contentScale = ContentScale.Crop)
                            }
                        }
                    }
                    PrimaryButton("Make the video from my picks", loading = busy) {
                        busy = true
                        scope.launch {
                            runCatching {
                                val shots = (j["shots"] as? List<*>).orEmpty().mapNotNull { it as? Map<*, *> }.filter { (it["styledOptions"] as? List<*>).orEmpty().size > 1 }
                                app.backend.ads("motion_pick", mapOf("jobId" to jobId, "picks" to shots.map { s -> val i = (s["index"] as Number).toInt(); mapOf("shot" to i, "option" to (picks[i] ?: 0)) }))
                            }.onSuccess { val id = jobId; jobId = null; job = null; jobId = id }.onFailure { msg = it.message }
                            busy = false
                        }
                    }
                }
                "ready" -> SeloCard {
                    H("Your ad is ready")
                    ((j["result"] as? Map<*, *>)?.get("videoUrl") as? String)?.let { AdVideo(it) }
                    (j["notes"] as? List<*>).orEmpty().forEach { Sub(it.toString()) }
                    PrimaryButton("Use on my listing", loading = busy) {
                        busy = true
                        scope.launch { runCatching { app.backend.motion("motion_apply", mapOf("jobId" to jobId, "listingId" to listingId)) }
                            .onSuccess { msg = "Your realistic ad is now on the listing. You can switch back to the original any time." }.onFailure { msg = it.message }; busy = false }
                    }
                    OutlineButton("Make another") { jobId = null; job = null; picks.clear() }
                }
                "failed" -> SeloCard { H("This ad couldn't be made"); Sub(j["error"]?.toString() ?: "Your photos are unchanged. Try different options."); OutlineButton("Try again") { jobId = null; job = null } }
                else -> {
                    Section("How it looks like it was taken") { opts("captureStyles").forEach { o -> SeloChip(o["label"].toString(), capture == o["id"]) { capture = o["id"].toString() } } }
                    Section("Light") { opts("lighting").forEach { o -> SeloChip(o["label"].toString(), lighting == o["id"]) { lighting = o["id"].toString() } } }
                    Section("Setting") {
                        opts("scenes").filter { it["id"] != "custom" && it["colour"] != true }.forEach { o -> SeloChip(o["label"].toString(), scene == o["id"]) { scene = o["id"].toString() } }
                    }
                    if (opts("scenes").firstOrNull { it["id"] == scene }?.get("model") != null)
                        Sub("A worn-by-a-model shot shows an adult AI model wearing your exact garment. For children's clothes use a flat lay, mannequin or rail.")
                    Section("Camera") { opts("cameraMoves").forEach { o -> SeloChip(o["label"].toString(), camera == o["id"]) { camera = o["id"].toString() } } }
                    Section("Shape") { opts("aspects").forEach { o -> SeloChip(o["label"].toString(), aspect == o["id"]) { aspect = o["id"].toString() } } }
                    Section("Pictures to choose from first") { (1..3).forEach { n -> SeloChip(if (n == 1) "Just make it" else "$n to pick from", variations == n) { variations = n } } }
                    OutlinedTextField(headline, { headline = it.take(40) }, Modifier.fillMaxWidth(), label = { Text("Headline (optional)") }, singleLine = true)
                    OutlinedTextField(cta, { cta = it.take(40) }, Modifier.fillMaxWidth(), label = { Text("Button text") }, singleLine = true)
                    PrimaryButton("Make my realistic ad", loading = busy) {
                        busy = true
                        scope.launch {
                            runCatching {
                                app.backend.motion("motion_create", mapOf("listingId" to listingId, "options" to mapOf(
                                    "aspect" to aspect, "durationSec" to 10, "defaultCamera" to camera, "capture" to capture, "lighting" to lighting,
                                    "background" to mapOf("scene" to scene), "variations" to variations, "pickFirst" to (variations > 1),
                                    "text" to mapOf("headline" to headline, "cta" to cta))))
                            }.onSuccess { jobId = it["jobId"] as? String; picks.clear(); msg = null }.onFailure { msg = it.message }
                            busy = false
                        }
                    }
                    Sub("Your original photos and video are always kept. The ad is only used when you tap \"Use on my listing\".")
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Section(title: String, chips: @Composable () -> Unit) = Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
    Text(title, fontWeight = FontWeight.Bold, fontSize = 14.sp)
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) { chips() }
}

@OptIn(UnstableApi::class)
@Composable
private fun AdVideo(url: String) {
    val ctx = LocalContext.current
    val player = remember(url) { ExoPlayer.Builder(ctx).build().apply { setMediaItem(MediaItem.fromUri(Uri.parse(url))); repeatMode = Player.REPEAT_MODE_ALL; prepare(); playWhenReady = true } }
    DisposableEffect(player) { onDispose { player.release() } }
    AndroidView({ PlayerView(it).apply { this.player = player } }, Modifier.fillMaxWidth().height(380.dp).clip(RoundedCornerShape(12.dp)))
}
