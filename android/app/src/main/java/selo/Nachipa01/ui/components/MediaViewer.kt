package selo.Nachipa01.ui.components

import android.net.Uri
import androidx.annotation.OptIn
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.ArrowForward
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.PlayCircle
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.media3.common.MediaItem
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.PlayerView
import kotlinx.coroutines.launch
import selo.Nachipa01.domain.MediaQuality

/** One photo or video in the full-screen gallery. */
data class GalleryItem(val url: String, val isVideo: Boolean = false, val label: String? = null)

/**
 * Full-screen gallery: every photo opens whole (nothing cropped). The buyer zooms themselves — pinch, or double-tap
 * for 2.5× and again to go back — and pans inside the photo. Swipe or use the arrows for the next and previous item;
 * videos play in the same gallery at their own proportions. Thumbnails along the bottom jump to any item.
 */
@Composable
fun MediaViewer(items: List<GalleryItem>, start: Int = 0, title: String? = null, onDismiss: () -> Unit) {
    if (items.isEmpty()) return
    val pager = rememberPagerState(initialPage = start.coerceIn(0, items.lastIndex)) { items.size }
    val scope = rememberCoroutineScope()
    var zoomed by remember { mutableStateOf(false) }
    Dialog(onDismiss, DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        Box(Modifier.fillMaxSize().background(Color.Black)) {
            HorizontalPager(pager, Modifier.fillMaxSize(), userScrollEnabled = !zoomed, key = { it }) { p ->
                val it = items[p]
                if (it.isVideo) GalleryVideo(it.url, active = pager.currentPage == p)
                else ZoomablePhoto(it.url, it.label ?: title, reset = pager.currentPage != p) { z -> if (pager.currentPage == p) zoomed = z }
            }
            Row(Modifier.fillMaxWidth().background(Color.Black.copy(.35f)).statusBarsPadding().padding(horizontal = 4.dp, vertical = 2.dp), verticalAlignment = Alignment.CenterVertically) {
                IconButton(onDismiss) { Icon(Icons.Outlined.Close, "Close", tint = Color.White) }
                Text(title ?: "", color = Color.White, fontWeight = FontWeight.Bold, maxLines = 1, modifier = Modifier.weight(1f))
                Text("${pager.currentPage + 1} / ${items.size}", color = Color.White, fontSize = 13.sp, modifier = Modifier.padding(end = 12.dp))
            }
            if (items.size > 1) {
                if (pager.currentPage > 0) IconButton({ scope.launch { pager.animateScrollToPage(pager.currentPage - 1) } },
                    Modifier.align(Alignment.CenterStart).padding(6.dp).background(Color.Black.copy(.4f), CircleShape)) { Icon(Icons.AutoMirrored.Outlined.ArrowBack, "Previous", tint = Color.White) }
                if (pager.currentPage < items.lastIndex) IconButton({ scope.launch { pager.animateScrollToPage(pager.currentPage + 1) } },
                    Modifier.align(Alignment.CenterEnd).padding(6.dp).background(Color.Black.copy(.4f), CircleShape)) { Icon(Icons.AutoMirrored.Outlined.ArrowForward, "Next", tint = Color.White) }
                Row(Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(10.dp).horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    items.forEachIndexed { i, g ->
                        Box(Modifier.size(52.dp).clip(RoundedCornerShape(8.dp)).border(2.dp, if (i == pager.currentPage) Color.White else Color.Transparent, RoundedCornerShape(8.dp))
                            .clickable(onClickLabel = "Show item ${i + 1}") { scope.launch { pager.animateScrollToPage(i) } }, contentAlignment = Alignment.Center) {
                            if (g.isVideo) Box(Modifier.fillMaxSize().background(Color(0xFF222230)), contentAlignment = Alignment.Center) { Icon(Icons.Outlined.PlayCircle, "Video", tint = Color.White) }
                            else ProductImage(g.url, null, Modifier.fillMaxSize(), Backdrop.DARK)
                        }
                    }
                }
            }
            if (!zoomed) Text("Pinch or double-tap to zoom", color = Color.White.copy(.7f), fontSize = 11.sp,
                modifier = Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(bottom = if (items.size > 1) 72.dp else 14.dp))
        }
    }
}

@Composable
private fun ZoomablePhoto(url: String, description: String?, reset: Boolean, onZoom: (Boolean) -> Unit) {
    var scale by remember(url) { mutableFloatStateOf(1f) }
    var pan by remember(url) { mutableStateOf(Offset.Zero) }
    var size by remember { mutableStateOf(IntSize.Zero) }
    var broken by remember(url) { mutableStateOf(false) }
    if (broken) { Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { PhotoFailed({ broken = false }) }; return }
    LaunchedEffect(reset) { if (reset) { scale = 1f; pan = Offset.Zero } }
    LaunchedEffect(scale) { onZoom(scale > 1.01f) }
    fun set(s: Float, p: Offset) {
        scale = s.coerceIn(1f, MediaQuality.MAX_ZOOM)
        val (x, y) = MediaQuality.clampPan(scale, p.x, p.y, size.width.toFloat(), size.height.toFloat()); pan = Offset(x, y)
    }
    Box(Modifier.fillMaxSize().onSizeChanged { size = it }
        .pointerInput(url) { detectTapGestures(onDoubleTap = { if (scale > 1.01f) set(1f, Offset.Zero) else set(MediaQuality.DOUBLE_TAP_ZOOM, Offset.Zero) }) }
        .pointerInput(url) {
            // Pinch zooms; a one-finger drag pans only while zoomed (otherwise the pager swipes to the next photo).
            detectTransformGestures(panZoomLock = false) { _, p, z, _ -> if (z != 1f || scale > 1.01f) set(scale * z, pan + p) }
        }, contentAlignment = Alignment.Center) {
        coil3.compose.AsyncImage(url, description, Modifier.fillMaxSize().graphicsLayer { scaleX = scale; scaleY = scale; translationX = pan.x; translationY = pan.y },
            contentScale = ContentScale.Fit, onError = { broken = true })
    }
}

@OptIn(UnstableApi::class)
@Composable
private fun GalleryVideo(url: String, active: Boolean) {
    val ctx = LocalContext.current
    val player = remember(url) { ExoPlayer.Builder(ctx).build().apply { setMediaItem(MediaItem.fromUri(Uri.parse(url))); prepare() } }
    LaunchedEffect(active) { player.playWhenReady = active }
    DisposableEffect(player) { onDispose { player.release() } }
    AndroidView({ PlayerView(it).apply { useController = true; resizeMode = AspectRatioFrameLayout.RESIZE_MODE_FIT; this.player = player } }, Modifier.fillMaxSize())
}
