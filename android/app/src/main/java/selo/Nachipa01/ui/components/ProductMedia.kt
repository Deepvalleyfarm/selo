package selo.Nachipa01.ui.components

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.BrokenImage
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/**
 * How buyers see a product photo everywhere in the app: the WHOLE photo, proportions kept, centred
 * (ContentScale.Fit, i.e. CSS object-fit: contain). Only the backdrop fills the space: a blurred, darkened copy of
 * the same photo, or a soft neutral colour for small tiles. Nothing is cropped, stretched or zoomed; buyers zoom
 * themselves in the full-screen viewer.
 *
 * Use ContentScale.Crop only for decoration (avatars, shop banners, promo backgrounds), never for the product.
 */
enum class Backdrop { BLUR, LIGHT, DARK }

@Composable
fun ProductImage(url: String?, contentDescription: String?, modifier: Modifier = Modifier, backdrop: Backdrop = Backdrop.BLUR,
                 failed: (@Composable (retry: () -> Unit) -> Unit)? = null) {
    if (url.isNullOrBlank()) return
    // With a "failed" slot, a photo that can't load is replaced by it (never a blank box); retry loads the photo again.
    var broken by remember(url) { mutableStateOf(false) }
    if (broken && failed != null) { Box(modifier, contentAlignment = Alignment.Center) { failed { broken = false } }; return }
    Box(modifier, contentAlignment = Alignment.Center) {
        when (backdrop) {
            Backdrop.BLUR -> coil3.compose.AsyncImage(url, null, Modifier.fillMaxSize().blur(28.dp)
                .drawWithContent { drawContent(); drawRect(Color.Black.copy(alpha = .35f)) }, contentScale = ContentScale.Crop)
            Backdrop.LIGHT -> Box(Modifier.fillMaxSize().drawWithContent { drawRect(Color(0xFFF4F4F6)) })
            Backdrop.DARK -> Box(Modifier.fillMaxSize().drawWithContent { drawRect(Color(0xFF15151C)) })
        }
        coil3.compose.AsyncImage(url, contentDescription, Modifier.fillMaxSize(), contentScale = ContentScale.Fit, alignment = Alignment.Center, onError = { broken = true })
    }
}

/** Shown in place of a photo that couldn't load: says so, and tapping it tries again. */
@Composable
fun PhotoFailed(retry: () -> Unit, compact: Boolean = false) = androidx.compose.foundation.layout.Column(
    Modifier.clickable(onClickLabel = "Load the photo again", onClick = retry).padding(if (compact) 4.dp else 16.dp), horizontalAlignment = Alignment.CenterHorizontally) {
    Icon(Icons.Outlined.BrokenImage, null, tint = Color.White.copy(alpha = .8f), modifier = Modifier.size(if (compact) 24.dp else 48.dp))
    Text(if (compact) "Photo didn't load" else "This photo couldn't load", color = Color.White, fontSize = if (compact) 10.sp else 14.sp, textAlign = TextAlign.Center)
    Text("Tap to retry", color = Color.White, fontSize = if (compact) 10.sp else 14.sp, fontWeight = FontWeight.Bold)
}
