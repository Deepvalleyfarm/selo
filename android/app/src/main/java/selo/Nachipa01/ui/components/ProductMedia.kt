package selo.Nachipa01.ui.components

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.unit.dp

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
fun ProductImage(url: String?, contentDescription: String?, modifier: Modifier = Modifier, backdrop: Backdrop = Backdrop.BLUR) {
    if (url.isNullOrBlank()) return
    Box(modifier, contentAlignment = Alignment.Center) {
        when (backdrop) {
            Backdrop.BLUR -> coil3.compose.AsyncImage(url, null, Modifier.fillMaxSize().blur(28.dp)
                .drawWithContent { drawContent(); drawRect(Color.Black.copy(alpha = .35f)) }, contentScale = ContentScale.Crop)
            Backdrop.LIGHT -> Box(Modifier.fillMaxSize().drawWithContent { drawRect(Color(0xFFF4F4F6)) })
            Backdrop.DARK -> Box(Modifier.fillMaxSize().drawWithContent { drawRect(Color(0xFF15151C)) })
        }
        coil3.compose.AsyncImage(url, contentDescription, Modifier.fillMaxSize(), contentScale = ContentScale.Fit, alignment = Alignment.Center)
    }
}
