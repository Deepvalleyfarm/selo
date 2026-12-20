package selo.Nachipa01.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import coil3.request.ImageRequest
import coil3.request.SuccessResult
import coil3.size.Size
import coil3.toBitmap
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import selo.Nachipa01.domain.MediaQuality
import selo.Nachipa01.ui.theme.Selo

/** Real pixel size and sharpness of an image (downloads it at full size once; null while loading or if it fails). */
@Composable
fun rememberQuality(url: String?): MediaQuality.Report? {
    val ctx = LocalContext.current
    var r by remember(url) { mutableStateOf<MediaQuality.Report?>(null) }
    LaunchedEffect(url) {
        if (url.isNullOrBlank()) return@LaunchedEffect
        r = withContext(Dispatchers.IO) {
            runCatching {
                val res = coil3.SingletonImageLoader.get(ctx).execute(ImageRequest.Builder(ctx).data(url).size(Size.ORIGINAL).build()) as? SuccessResult ?: return@runCatching null
                val b = res.image.toBitmap()
                MediaQuality.assess(res.image.width, res.image.height, selo.Nachipa01.data.repo.MediaPrep.sharpness(b))
            }.getOrNull()
        }
    }
    return r
}

/** "1600 × 1200 · Landscape · High quality", with advice when the photo is small or blurry. */
@Composable
fun QualityLine(label: String, q: MediaQuality.Report?) {
    Column {
        Text(label, fontWeight = FontWeight.Bold, fontSize = 13.sp)
        if (q == null) Text("Checking size and sharpness…", color = Selo.Mute, fontSize = 12.sp)
        else {
            Text("${q.dimensions} px · ${q.orientation} · ${q.label}", fontSize = 12.sp,
                color = when (q.level) { MediaQuality.Level.HIGH, MediaQuality.Level.GOOD -> Selo.Green; MediaQuality.Level.FAIR -> Selo.Amber; else -> Selo.Red })
            q.note?.let { Text(it, color = Selo.Mute, fontSize = 11.5.sp) }
        }
    }
}

/**
 * Before-and-after: both photos are shown whole at the same place; drag the handle (or tap) to reveal more of either.
 * Left of the handle is the original, right is the enhanced version.
 */
@Composable
fun BeforeAfter(original: String, enhanced: String, modifier: Modifier = Modifier) {
    var split by remember { mutableFloatStateOf(0.5f) }
    Box(modifier.clip(RoundedCornerShape(14.dp)).background(Color(0xFF15151C))
        .pointerInput(Unit) { detectTapGestures { split = (it.x / size.width).coerceIn(0f, 1f) } }
        .pointerInput(Unit) { detectHorizontalDragGestures { ch, dx -> ch.consume(); split = (split + dx / size.width).coerceIn(0f, 1f) } }) {
        coil3.compose.AsyncImage(enhanced, "Enhanced photo", Modifier.fillMaxSize(), contentScale = ContentScale.Fit)
        coil3.compose.AsyncImage(original, "Original photo", Modifier.fillMaxSize().drawWithContent { clipRect(right = size.width * split) { this@drawWithContent.drawContent() } },
            contentScale = ContentScale.Fit)
        BoxWithConstraints(Modifier.fillMaxSize()) {
            Box(Modifier.fillMaxHeight().width(3.dp).offset(x = maxWidth * split - 1.5.dp).background(Color.White))
            Box(Modifier.size(28.dp).offset(x = maxWidth * split - 14.dp, y = maxHeight / 2 - 14.dp).background(Color.White, androidx.compose.foundation.shape.CircleShape))
        }
        Text("ORIGINAL", color = Color.White, fontSize = 10.sp, fontWeight = FontWeight.ExtraBold, modifier = Modifier.align(Alignment.TopStart).padding(8.dp).background(Color.Black.copy(.5f), RoundedCornerShape(6.dp)).padding(horizontal = 6.dp, vertical = 2.dp))
        Text("ENHANCED", color = Color.White, fontSize = 10.sp, fontWeight = FontWeight.ExtraBold, modifier = Modifier.align(Alignment.TopEnd).padding(8.dp).background(Selo.Red.copy(.85f), RoundedCornerShape(6.dp)).padding(horizontal = 6.dp, vertical = 2.dp))
    }
}

/** Exactly how buyers will see the photo: the feed (full screen) and a product card, with the same component the app uses. */
@Composable
fun BuyerPreview(url: String, title: String, price: String, modifier: Modifier = Modifier) {
    Row(modifier, horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.Top) {
        Column(Modifier.weight(1f), horizontalAlignment = Alignment.CenterHorizontally) {
            Box(Modifier.fillMaxWidth().aspectRatio(9f / 16f).clip(RoundedCornerShape(16.dp)).background(Color.Black)) {
                ProductImage(url, "$title, as buyers see it in the feed", Modifier.fillMaxSize())
                Column(Modifier.align(Alignment.BottomStart).fillMaxWidth().background(Brush.verticalGradient(listOf(Color.Transparent, Color.Black.copy(.6f)))).padding(8.dp)) {
                    Text(title, color = Color.White, fontWeight = FontWeight.Bold, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(price, color = Color.White, fontWeight = FontWeight.ExtraBold, fontSize = 12.sp)
                }
            }
            Text("Feed", color = Selo.Mute, fontSize = 11.sp)
        }
        Column(Modifier.weight(1f), horizontalAlignment = Alignment.CenterHorizontally) {
            Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(Color.White)) {
                Box(Modifier.fillMaxWidth().aspectRatio(.8f)) { ProductImage(url, "$title, as buyers see it on a card", Modifier.fillMaxSize(), Backdrop.LIGHT) }
                Text(title, fontWeight = FontWeight.Bold, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(start = 8.dp, end = 8.dp, top = 6.dp))
                Text(price, color = Selo.Red, fontWeight = FontWeight.ExtraBold, fontSize = 12.sp, modifier = Modifier.padding(start = 8.dp, bottom = 8.dp))
            }
            Text("Product card", color = Selo.Mute, fontSize = 11.sp)
        }
    }
}

/**
 * The seller's review screen for an AI-enhanced photo (Fashion Studio, Listing Studio): before-and-after, real sizes
 * and quality of both, a full-screen view, and the buyer preview. Nothing changes until the seller taps a button.
 */
@Composable
fun CompareScreen(original: String, enhanced: String, title: String, price: String, onDismiss: () -> Unit,
                  useLabel: String = "Use enhanced photo", onUse: (() -> Unit)?, onRestore: (() -> Unit)? = null, onRegenerate: (() -> Unit)? = null) {
    var full by remember { mutableStateOf(false) }
    var tab by remember { mutableStateOf(0) }
    val qo = rememberQuality(original); val qe = rememberQuality(enhanced)
    Dialog(onDismiss, DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(Modifier.fillMaxSize(), color = Selo.Surface) {
            Column {
                SeloHeader("Compare", title, onBack = onDismiss)
                Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        SeloChip("Before & after", tab == 0) { tab = 0 }; SeloChip("As buyers see it", tab == 1) { tab = 1 }
                    }
                    if (tab == 0) BeforeAfter(original, enhanced, Modifier.fillMaxWidth().aspectRatio(.8f))
                    else BuyerPreview(enhanced, title, price, Modifier.fillMaxWidth())
                    OutlineButton("View full screen") { full = true }
                    SeloCard {
                        QualityLine("Original", qo); Spacer(Modifier.height(8.dp)); QualityLine("Enhanced", qe)
                        if (qo != null && qe != null && MediaQuality.enlarged(qo, qe))
                            Text("The enhanced version is larger than your photo; extra pixels add no real detail.", color = Selo.Mute, fontSize = 11.5.sp)
                    }
                    NoteBox("The enhanced photo keeps your product's real shape, colours and proportions. Your original is always kept and can be restored.", Tone.INFO)
                }
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    onUse?.let { PrimaryButton(useLabel, onClick = it) }
                    onRegenerate?.let { OutlineButton("Regenerate", onClick = it) }
                    onRestore?.let { OutlineButton("Restore my original", onClick = it) }
                }
            }
        }
    }
    if (full) MediaViewer(listOf(GalleryItem(original, label = "Original"), GalleryItem(enhanced, label = "Enhanced")), 1, title) { full = false }
}
