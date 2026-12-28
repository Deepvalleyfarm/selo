package selo.Nachipa01.ui.screens.seller

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.ImageDecoder
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.Shader
import android.net.Uri
import android.os.Build
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.segmentation.subject.SubjectSegmentation
import com.google.mlkit.vision.segmentation.subject.SubjectSegmenterOptions
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withContext
import selo.Nachipa01.domain.StudioEffects
import selo.Nachipa01.domain.StudioEffects.Background
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.components.*
import selo.Nachipa01.ui.theme.Selo
import java.io.File
import java.util.UUID

/* ============================================================ 2c. photo background */

private const val MAX_SIDE = 1600

private fun decode(ctx: Context, uri: Uri): Bitmap? = runCatching {
    if (Build.VERSION.SDK_INT >= 28) ImageDecoder.decodeBitmap(ImageDecoder.createSource(ctx.contentResolver, uri)) { d, info, _ ->
        d.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
        val s = maxOf(info.size.width, info.size.height); if (s > MAX_SIDE) d.setTargetSize(info.size.width * MAX_SIDE / s, info.size.height * MAX_SIDE / s)
    } else ctx.contentResolver.openInputStream(uri)!!.use { BitmapFactory.decodeStream(it) }?.let { b ->
        val s = maxOf(b.width, b.height); if (s > MAX_SIDE) Bitmap.createScaledBitmap(b, b.width * MAX_SIDE / s, b.height * MAX_SIDE / s, true) else b }
}.getOrNull()

/** Share of the photo the cut-out covers (sampled), to reject masks that missed the product or took everything. */
private fun coverage(fg: Bitmap): Float {
    var hit = 0; var n = 0
    for (y in 0 until fg.height step 8) for (x in 0 until fg.width step 8) { n++; if ((fg.getPixel(x, y) ushr 24) > 128) hit++ }
    return if (n == 0) 0f else hit / n.toFloat()
}

/** The new background, then the product on top. */
fun composite(orig: Bitmap, fg: Bitmap, bg: Background): Bitmap {
    val w = orig.width; val h = orig.height
    val out = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
    val c = Canvas(out)
    when (bg) {
        is StudioEffects.Colour -> c.drawColor(bg.argb.toInt())
        is StudioEffects.Scene -> {
            c.drawRect(0f, 0f, w.toFloat(), h.toFloat(), Paint().apply { shader = LinearGradient(0f, 0f, 0f, h.toFloat(), bg.top.toInt(), bg.bottom.toInt(), Shader.TileMode.CLAMP) })
            if (bg.floor) c.drawRect(0f, h * .72f, w.toFloat(), h.toFloat(), Paint().apply { color = 0x22000000 })
        }
        StudioEffects.Blur -> {
            // Cheap, strong blur: shrink a lot, then stretch back with filtering (twice for smoother edges).
            val small = Bitmap.createScaledBitmap(orig, (w / 32).coerceAtLeast(2), (h / 32).coerceAtLeast(2), true)
            val mid = Bitmap.createScaledBitmap(small, (w / 8).coerceAtLeast(2), (h / 8).coerceAtLeast(2), true)
            c.drawBitmap(mid, null, Rect(0, 0, w, h), Paint(Paint.FILTER_BITMAP_FLAG))
        }
    }
    c.drawBitmap(fg, null, Rect(0, 0, w, h), Paint(Paint.FILTER_BITMAP_FLAG or Paint.ANTI_ALIAS_FLAG))
    return out
}

private data class Cut(val uri: Uri, val orig: Bitmap, val fg: Bitmap?, val usable: Boolean)

/**
 * Cuts the product out on the phone (ML Kit subject segmentation) and puts it on a colour, a blur of the
 * original, or one of 12 scenes — applied to every photo. Photos where the cut-out isn't trustworthy stay as they were.
 */
@Composable
fun PhotoBackgroundScreen(onBack: () -> Unit) {
    val ctx = LocalContext.current
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    val originals = remember { app.capturedMedia.toList() }
    var cuts by remember { mutableStateOf<List<Cut>?>(null) }
    var failed by remember { mutableStateOf<String?>(null) }
    var bg by remember { mutableStateOf(app.photoBackground.value ?: StudioEffects.COLOURS.first()) }
    var saving by remember { mutableStateOf(false) }

    var status by remember { mutableStateOf<String?>("Finding the product in your photos…") }
    LaunchedEffect(Unit) {
        val seg = SubjectSegmentation.getClient(SubjectSegmenterOptions.Builder().enableForegroundBitmap().build())
        try {
            val decoded = originals.map { u -> u to withContext(Dispatchers.IO) { decode(ctx, u) } }
            if (decoded.all { it.second == null }) { failed = "Your photos can't be opened any more. Go back, remove them and add them again."; return@LaunchedEffect }
            // The cut-out tool is a Google Play services module. If it isn't on the phone yet, ask for it NOW (with
            // progress) instead of waiting for Android to fetch it in the background some time later.
            val mi = com.google.android.gms.common.moduleinstall.ModuleInstall.getClient(ctx)
            val have = runCatching { mi.areModulesAvailable(seg).await().areModulesAvailable() }.getOrDefault(true)
            if (!have) {
                status = "Downloading the background tool (one time, about 5 MB)…"
                val req = com.google.android.gms.common.moduleinstall.ModuleInstallRequest.newBuilder().addApi(seg)
                    .setListener { u -> u.progressInfo?.let { p -> if (p.totalBytesToDownload > 0) status = "Downloading the background tool… ${100 * p.bytesDownloaded / p.totalBytesToDownload}%" } }.build()
                val ok = runCatching { mi.installModules(req).await() }.isSuccess
                // installModules returns when the request is accepted; wait (up to 2 min) until the module is ready.
                val ready = ok && kotlinx.coroutines.withTimeoutOrNull(120_000) {
                    while (!runCatching { mi.areModulesAvailable(seg).await().areModulesAvailable() }.getOrDefault(false)) delay(1_500)
                    true
                } == true
                if (!ready) { failed = "The background tool couldn't download. Connect to Wi-Fi or mobile data, make sure Google Play services is up to date, then open this screen again."; return@LaunchedEffect }
            }
            status = "Finding the product in your photos…"
            cuts = decoded.mapNotNull { (u, b) ->
                if (b == null) return@mapNotNull null
                val fg = runCatching { seg.process(InputImage.fromBitmap(b, 0)).await().foregroundBitmap }.getOrNull()
                Cut(u, b, fg, fg != null && StudioEffects.maskUsable(withContext(Dispatchers.Default) { coverage(fg) }))
            }
            status = null
            if (cuts!!.none { it.fg != null }) failed = "We couldn't find the product in these photos. Try a photo where the product fills more of the picture."
        } finally { seg.close() }
    }
    val cover = cuts?.firstOrNull { it.usable }
    val preview = remember(cover, bg) { cover?.let { composite(it.orig, it.fg!!, bg) } }

    fun apply() = scope.launch {
        val list = cuts ?: return@launch
        saving = true
        val out = runCatching { withContext(Dispatchers.Default) {
            list.map { c ->
                if (!c.usable) c.uri else {
                    val f = File(selo.Nachipa01.data.repo.MediaPrep.mediaDir(ctx), "bg-${UUID.randomUUID()}.jpg")
                    f.outputStream().use { composite(c.orig, c.fg!!, bg).compress(Bitmap.CompressFormat.JPEG, 90, it) }
                    Uri.fromFile(f)
                }
            }
        } }.getOrElse { saving = false; app.fail("We couldn't save these photos. Free some space on your phone and try again."); return@launch }
        app.capturedMedia.clear(); app.capturedMedia.addAll(out)
        app.photoBackground.value = bg
        val skipped = list.count { !it.usable }
        if (skipped > 0) app.info("$skipped photo${if (skipped == 1) "" else "s"} kept the original background — we couldn't find the product clearly.")
        else app.ok("Background changed")
        saving = false; onBack()
    }

    Column(Modifier.fillMaxSize()) {
        SeloHeader("Change background", "Applies to all your photos", onBack = onBack)
        FormColumn {
            Box(Modifier.fillMaxWidth().aspectRatio(1f).clip(RoundedCornerShape(16.dp)).background(Selo.RedTint), contentAlignment = Alignment.Center) {
                when {
                    preview != null -> Image(preview.asImageBitmap(), "Preview", Modifier.fillMaxSize(), contentScale = ContentScale.Fit)
                    failed != null -> Text(failed!!, color = Selo.Red, modifier = Modifier.padding(20.dp))
                    cuts != null -> Text("We couldn't find the product clearly in these photos. Try a photo with the product in the centre on a plain surface.", modifier = Modifier.padding(20.dp))
                    else -> Column(horizontalAlignment = Alignment.CenterHorizontally) { CircularProgressIndicator(color = Selo.Red); Text(status ?: "Finding your product…", modifier = Modifier.padding(top = 8.dp, start = 16.dp, end = 16.dp)) }
                }
            }
            BgRow("Colours", StudioEffects.COLOURS, bg) { bg = it }
            BgRow("Scenes", StudioEffects.SCENES, bg) { bg = it }
            BgRow("Soft focus", listOf(StudioEffects.Blur), bg) { bg = it }
            Sub("Tip: the product is cut out on your phone. Check the edges in the preview before you continue.")
            PrimaryButton("Use this background", loading = saving, whyDisabled = "Wait for the preview.", enabled = cover != null && !saving) { apply() }
            if (app.photoBackground.value != null) OutlineButton("Keep the original photos") { app.photoBackground.value = null; onBack() }
        }
    }
}

@Composable
internal fun BgRow(label: String, items: List<Background>, value: Background?, onPick: (Background) -> Unit) {
    Text(label, fontWeight = FontWeight.Bold, fontSize = 13.sp)
    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        items.forEach { b ->
            val fill = when (b) {
                is StudioEffects.Colour -> Brush.linearGradient(listOf(Color(b.argb), Color(b.argb)))
                is StudioEffects.Scene -> Brush.verticalGradient(listOf(Color(b.top), Color(b.bottom)))
                StudioEffects.Blur -> Brush.linearGradient(listOf(Color(0xFFBFC8D6), Color(0xFF7D8796)))
            }
            Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.width(64.dp).clickable { onPick(b) }) {
                Box(Modifier.size(52.dp).clip(RoundedCornerShape(12.dp)).background(fill)
                    .border(if (b == value) 3.dp else 1.dp, if (b == value) Selo.Red else Color(0x33000000), RoundedCornerShape(12.dp)))
                Text(b.label, fontSize = 10.sp, maxLines = 1)
            }
        }
    }
}
