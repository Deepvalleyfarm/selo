package selo.Nachipa01.ui.screens.seller

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import selo.Nachipa01.domain.FashionPreview
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.components.*
import selo.Nachipa01.ui.theme.Selo

/**
 * Colour & size previews (seller): which size the photos show, and for each colour its own photos/video, either the
 * seller's own or an AI colour preview made from the main photo/video. AI previews only reach buyers after the seller
 * approves them, and buyers see them labelled.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun FashionPreviewsScreen(listingId: String, onBack: () -> Unit) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    var data by remember { mutableStateOf<Map<*, *>?>(null) }
    var err by remember { mutableStateOf<String?>(null) }
    var msg by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf<String?>(null) }
    var tick by remember { mutableIntStateOf(0) }
    var job by remember { mutableStateOf<Map<*, *>?>(null) }
    var jobId by remember { mutableStateOf<String?>(null) }
    val pickColours = remember { mutableStateListOf<String>() }
    var withVideo by remember { mutableStateOf(false) }
    var uploadFor by remember { mutableStateOf<Pair<String, Boolean>?>(null) } // colour, isVideo

    LaunchedEffect(tick) {
        runCatching { app.backend.ads("fashionPreview_get", mapOf("listingId" to listingId)) }.onSuccess { d ->
            data = d; err = null
            if (jobId == null) ((d["jobs"] as? List<*>)?.firstOrNull() as? Map<*, *>)?.let { j -> if (j["status"] == "processing") jobId = j["id"] as? String else job = j }
        }.onFailure { err = it.message }
    }
    LaunchedEffect(jobId) {
        val id = jobId ?: return@LaunchedEffect
        var misses = 0 // a dropped connection must not leave the progress bar standing still for good
        while (true) {
            val j = runCatching { app.backend.ads("colourways_status", mapOf("jobId" to id)) }.getOrNull()
            if (j != null) job = j
            misses = if (j == null) misses + 1 else 0
            if (misses >= 12) { job = null; msg = "We lost the connection. Your work continues; open this screen again to see it."; break }
            if (j != null && j["status"] != "processing") break
            delay(5000)
        }
    }
    val run: (String, suspend () -> String?) -> Unit = { label, block ->
        busy = label
        scope.launch { runCatching { block() }.onSuccess { msg = it; tick++ }.onFailure { msg = it.message }; busy = null }
    }
    val pickImages = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(4)) { uris ->
        val c = uploadFor?.first ?: return@rememberLauncherForActivityResult
        if (uris.isNotEmpty()) run("Uploading photos of $c…") {
            val paths = app.backend.uploadMedia(uris) {}
            app.backend.ads("variantMedia_save", mapOf("listingId" to listingId, "colour" to c, "imagePaths" to paths)); "Photos of $c saved."
        }
    }
    val pickVideo = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        val c = uploadFor?.first ?: return@rememberLauncherForActivityResult
        if (uri != null) run("Uploading the video of $c…") {
            val paths = app.backend.uploadMedia(listOf(uri)) {}
            app.backend.ads("variantMedia_save", mapOf("listingId" to listingId, "colour" to c, "videoPath" to paths.first())); "Video of $c saved."
        }
    }

    Column(Modifier.fillMaxSize().background(Selo.Surface)) {
        Row(Modifier.fillMaxWidth().background(Color.White).padding(8.dp), verticalAlignment = Alignment.CenterVertically) {
            IconButton(onBack) { Icon(Icons.AutoMirrored.Outlined.ArrowBack, "Back") }
            Column { Text("Colour & size previews", fontWeight = FontWeight.ExtraBold, fontSize = 17.sp); Text("What buyers see when they pick a colour and size", fontSize = 12.sp, color = Selo.Mute) }
        }
        val d = data
        if (d == null) { Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { if (err != null) Text(err!!, color = Selo.Mute) else CircularProgressIndicator(color = Selo.Red) }; return@Column }
        val colours = (d["colours"] as? List<*>).orEmpty().map { it.toString() }
        val sizes = (d["sizes"] as? List<*>).orEmpty().map { it.toString() }
        val shown = d["shownSize"] as? String
        val media = FashionPreview.parse(d["variantMedia"])
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(14.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            msg?.let { Text(it, color = Selo.Ink, fontSize = 13.sp, modifier = Modifier.fillMaxWidth().background(Selo.RedTint, RoundedCornerShape(10.dp)).padding(10.dp)) }
            busy?.let { Row(verticalAlignment = Alignment.CenterVertically) { CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = Selo.Red); Text("  $it", fontSize = 13.sp) } }
            if (colours.isEmpty()) { SeloCard { H("Add colours first"); Sub("Set the product's sizes and colours (Sizes & stock), then come back to add a photo or video for each colour.") }; return@Column }

            SeloCard {
                H("Size shown in your photos")
                Sub("Buyers who pick another size see how it compares with this one (from your size chart when it has measurements).")
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    sizes.forEach { s -> SeloChip(s, s == shown) { run("Saving…") { app.backend.ads("fit_save", mapOf("listingId" to listingId, "shownSize" to s)); "Buyers will compare sizes with $s." } } }
                }
            }

            SeloCard {
                H("AI colour previews")
                Sub("Selo AI recolours your main photo${if (d["hasVideo"] == true) " (and video)" else ""} into the colours you choose. Only the garment's colour changes. You check each one and approve it before buyers see it, and buyers see it marked as an AI colour preview.")
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    colours.forEach { c -> SeloChip(c, c in pickColours) { if (c in pickColours) pickColours.remove(c) else if (pickColours.size < 6) pickColours.add(c) } }
                }
                if (d["hasVideo"] == true) Row(verticalAlignment = Alignment.CenterVertically) {
                    Switch(withVideo, { withVideo = it }); Text("  Also recolour the video (takes a few minutes)", fontSize = 13.sp)
                }
                PrimaryButton("Make colour previews", enabled = pickColours.isNotEmpty() && busy == null && job?.get("status") != "processing") {
                    run("Starting…") {
                        val r = app.backend.ads("colourways_start", mapOf("listingId" to listingId, "colours" to pickColours.toList(), "video" to withVideo))
                        jobId = r["jobId"] as? String; job = null; pickColours.clear(); "Making your colour previews. You can leave this screen; we'll notify you."
                    }
                }
                job?.let { j ->
                    when (j["status"]) {
                        "processing" -> Row(verticalAlignment = Alignment.CenterVertically) { CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = Selo.Purple); Text("  Making colour previews…", fontSize = 13.sp) }
                        "failed" -> Text("These colour previews couldn't be made. Add your own photos of each colour instead.", color = Selo.Mute, fontSize = 13.sp)
                        else -> (j["colours"] as? List<*>).orEmpty().mapNotNull { it as? Map<*, *> }.forEach { r ->
                            val c = r["colour"].toString()
                            Row(Modifier.fillMaxWidth().padding(top = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                                (r["imageUrl"] as? String)?.let { coil3.compose.AsyncImage(it, "AI preview $c", Modifier.size(72.dp).clip(RoundedCornerShape(10.dp)), contentScale = ContentScale.Crop) }
                                Column(Modifier.weight(1f).padding(horizontal = 10.dp)) {
                                    Text(c, fontWeight = FontWeight.Bold)
                                    Text(listOfNotNull(r["imageUrl"]?.let { "photo" }, r["videoUrl"]?.let { "video" }).joinToString(" + ").ifBlank { "couldn't be made" }, fontSize = 12.sp, color = Selo.Mute)
                                }
                                if (r["status"] == "ready") OutlinedButton({ run("Approving $c…") {
                                    val a = app.backend.ads("variantMedia_approve", mapOf("jobId" to j["id"], "colour" to c))
                                    ((a["notes"] as? List<*>)?.joinToString(" ")).takeUnless { it.isNullOrBlank() } ?: "$c approved: buyers now see it when they pick $c."
                                } }) { Text("Approve", color = Selo.Red, fontWeight = FontWeight.Bold) }
                            }
                        }
                    }
                }
            }

            colours.forEach { c ->
                val m = media[FashionPreview.colourKey(c)]
                SeloCard {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(c, fontWeight = FontWeight.ExtraBold, fontSize = 15.sp, modifier = Modifier.weight(1f))
                        if (m != null) TextButton({ run("Removing…") { app.backend.ads("variantMedia_remove", mapOf("listingId" to listingId, "colour" to c, "what" to "all")); "$c previews removed." } }) {
                            Text("Remove", color = Selo.Mute) }
                    }
                    if (m == null || (m.images.isEmpty() && m.video == null)) Sub("No photo of this colour yet: buyers see your main photos.")
                    else Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        m.images.forEach { i -> Thumb(i.url, if (i.ai) "AI" else "Yours") }
                        m.video?.let { v -> Thumb(v.posterUrl ?: m.images.firstOrNull()?.url, if (v.ai) "AI video" else "Your video") }
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedButton({ uploadFor = c to false; pickImages.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }, enabled = busy == null) { Text("Add my photos") }
                        OutlinedButton({ uploadFor = c to true; pickVideo.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.VideoOnly)) }, enabled = busy == null) { Text("Add my video") }
                    }
                }
            }
            Text("Tip: your own photos of a colour always replace an AI preview of it. Real photos sell better.", fontSize = 12.sp, color = Selo.Mute)
        }
    }
}

@Composable
private fun Thumb(url: String?, tag: String) = Box(Modifier.size(84.dp).clip(RoundedCornerShape(10.dp)).background(Selo.Line)) {
    url?.let { coil3.compose.AsyncImage(it, tag, Modifier.fillMaxSize(), contentScale = ContentScale.Crop) }
    Text(tag, color = Color.White, fontSize = 10.sp, fontWeight = FontWeight.Bold, modifier = Modifier.align(Alignment.BottomStart).padding(4.dp)
        .background(if (tag.startsWith("AI")) Selo.Purple else Color.Black.copy(.6f), RoundedCornerShape(6.dp)).padding(horizontal = 5.dp, vertical = 2.dp))
}
