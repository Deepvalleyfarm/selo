package selo.Nachipa01.ui.components

import android.net.Uri
import androidx.annotation.OptIn
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.TransformOrigin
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
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.PlayerView
import selo.Nachipa01.data.model.Listing
import selo.Nachipa01.domain.FashionPreview
import selo.Nachipa01.domain.SizeSystem
import selo.Nachipa01.ui.theme.Selo

/**
 * The buyer's preview while choosing a colour and size: the chosen colour's own photo or video (AI colour previews say so),
 * the size on top of the picture and video, and a size view that draws the chosen size against the size in the photos.
 */
@Composable
fun ColourSizePreview(l: Listing, colour: String?, size: String?, systems: List<SizeSystem>) {
    val sys = systems.firstOrNull { s -> l.variants.firstOrNull()?.sizeSystem == s.id }
    val sizes = sys?.sizes ?: l.variants.map { it.size }.distinct()
    val photos = l.photoUrls.ifEmpty { listOfNotNull(l.thumbUrl) }
    val p = remember(l.id, colour, size) {
        FashionPreview.buyerPreview(photos.distinct(), l.videoUrl, l.variantMedia, l.fashion, colour, size, sizes, sys?.footCm.orEmpty())
    }
    var mode by remember(l.id) { mutableStateOf("photo") }
    val modes = listOfNotNull("photo" to "Photo", p.video?.let { "video" to "Video" }, size?.let { "size" to "Size view" })
    if (mode !in modes.map { it.first }) mode = "photo"
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Box(Modifier.fillMaxWidth().height(260.dp).clip(RoundedCornerShape(14.dp)).background(Color(0xFFF4F4F6))) {
            when (mode) {
                "video" -> p.video?.let { PreviewVideoPlayer(it.url) }
                "size" -> SizeView(p.images.firstOrNull()?.let { it.cutoutUrl ?: it.url }, p.fit?.scale ?: 1f, p.fit?.shownSize, size)
                else -> p.images.firstOrNull()?.let { coil3.compose.AsyncImage(it.url, "Preview of ${colour ?: "the product"}", Modifier.fillMaxSize(), contentScale = ContentScale.Fit) }
            }
            // What the buyer chose, on the picture and on the video.
            Row(Modifier.align(Alignment.TopStart).padding(8.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                colour?.let { Tag(it) }; size?.let { Tag("Size $it") }
            }
            if (p.aiColour && mode != "size") Tag("AI colour preview", Selo.Purple, Modifier.align(Alignment.BottomStart).padding(8.dp))
        }
        if (modes.size > 1) Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) { modes.forEach { (id, label) -> SeloChip(label, mode == id) { mode = id } } }
        if (colour != null && p.colourShown == null && l.variantMedia.isNotEmpty()) Text("No photo of $colour yet: these photos show another colour.", fontSize = 12.sp, color = Selo.Mute)
        p.fit?.let { Text(it.label, fontSize = 12.5.sp, color = Selo.Ink, fontWeight = FontWeight.SemiBold) }
        if (p.aiColour) Text("The colour was simulated from the seller's photo and approved by the seller. Shades can differ a little from the real item.", fontSize = 11.sp, color = Selo.Mute)
    }
}

@Composable
private fun Tag(text: String, bg: Color = Color.Black.copy(alpha = .62f), modifier: Modifier = Modifier) =
    Text(text, color = Color.White, fontSize = 11.sp, fontWeight = FontWeight.Bold, modifier = modifier.background(bg, RoundedCornerShape(8.dp)).padding(horizontal = 8.dp, vertical = 4.dp))

/** The size in the photos as a faint outline behind, the chosen size in front, both standing on the same line. */
@Composable
private fun SizeView(url: String?, scale: Float, shown: String?, chosen: String?) {
    Box(Modifier.fillMaxSize().padding(top = 30.dp, bottom = 12.dp), contentAlignment = Alignment.BottomCenter) {
        if (url == null) { Text("No photo to compare yet", color = Selo.Mute, modifier = Modifier.align(Alignment.Center)); return@Box }
        val base = Modifier.fillMaxHeight(0.82f).aspectRatio(0.75f)
        coil3.compose.AsyncImage(url, "Size in the photos", base.alpha(0.22f), contentScale = ContentScale.Fit)
        Box(base.border(BorderStroke(1.dp, Selo.Mute.copy(alpha = .5f)), RoundedCornerShape(6.dp)))
        coil3.compose.AsyncImage(url, "Size $chosen", base.graphicsLayer { scaleX = scale; scaleY = scale; transformOrigin = TransformOrigin(0.5f, 1f) }, contentScale = ContentScale.Fit)
        Row(Modifier.align(Alignment.TopCenter), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            if (shown != null) Text("Outline: $shown (in photos)", fontSize = 11.sp, color = Selo.Mute)
            if (chosen != null) Text("Solid: $chosen", fontSize = 11.sp, color = Selo.Ink, fontWeight = FontWeight.Bold)
        }
    }
}

@OptIn(UnstableApi::class)
@Composable
private fun PreviewVideoPlayer(url: String) {
    val ctx = LocalContext.current
    val player = remember(url) { ExoPlayer.Builder(ctx).build().apply { setMediaItem(MediaItem.fromUri(Uri.parse(url))); repeatMode = Player.REPEAT_MODE_ALL; volume = 0f; prepare(); playWhenReady = true } }
    DisposableEffect(player) { onDispose { player.release() } }
    AndroidView({ PlayerView(it).apply { useController = false; resizeMode = AspectRatioFrameLayout.RESIZE_MODE_FIT; this.player = player } }, Modifier.fillMaxSize())
}
