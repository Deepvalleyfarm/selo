package selo.Nachipa01.ui.components

import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import selo.Nachipa01.data.model.Advert
import selo.Nachipa01.domain.Fees
import selo.Nachipa01.ui.AppState

const val BANNER_INTERVAL_MS = 6_000L

/** Icon for a banner without a photo, by the studio's business type (or the older theme name). */
internal fun advertIcon(type: String): ImageVector = when (type) {
    "electronics" -> Icons.Outlined.PhoneAndroid
    "food" -> Icons.Outlined.LunchDining
    "solar" -> Icons.Outlined.WbSunny
    "fashion", "clothing" -> Icons.Outlined.Checkroom
    "cars" -> Icons.Outlined.DirectionsCar
    "realestate" -> Icons.Outlined.House
    "beauty" -> Icons.Outlined.Spa
    "home" -> Icons.Outlined.Chair
    "hardware" -> Icons.Outlined.Handyman
    "services" -> Icons.Outlined.ConfirmationNumber
    else -> Icons.Outlined.Eco
}

/** The price line: the studio's text, or the K amount of a banner saved before the studio. */
fun Advert.priceLine(): String = priceText ?: if (priceNgwee > 0) Fees.formatK(priceNgwee).removeSuffix(".00") else ""

/**
 * What a banner tap does. In-app items open their screen (after log in when tapped on the welcome screen); web pages open
 * outside the app (https only); a banner with nothing linked does nothing.
 */
fun openAdvert(app: AppState, ad: Advert, signedIn: Boolean) {
    ad.externalUrl?.let { app.openExternal.value = it; return }
    val route = ad.route ?: return
    when {
        signedIn -> app.navRequest.value = route
        ad.kind == "listing" -> { app.pendingListingId.value = ad.linkId ?: ad.listingId; app.toast.value = "Log in or sign up to see this offer." }
        else -> { app.pendingRoute.value = route; app.toast.value = "Log in or sign up to see this offer." }
    }
}

/**
 * Sponsored banners sliding at a moderate pace (6 s per banner, gentle 900 ms glide); pauses while the user swipes.
 * [onDark]: true on the red welcome header (white dots), false on the white home screen.
 */
@Composable
fun AdvertCarousel(ads: List<Advert>, onDark: Boolean = true, modifier: Modifier = Modifier, onOpen: (Advert) -> Unit) {
    if (ads.isEmpty()) return
    val pager = rememberPagerState { ads.size }
    val scope = rememberCoroutineScope()
    LaunchedEffect(ads.size) {
        while (ads.size > 1) {
            delay(BANNER_INTERVAL_MS)
            if (!pager.isScrollInProgress) pager.animateScrollToPage((pager.currentPage + 1) % ads.size, animationSpec = tween(900, easing = FastOutSlowInEasing))
        }
    }
    Column(modifier.padding(horizontal = 16.dp)) {
        HorizontalPager(pager, pageSpacing = 12.dp, modifier = Modifier.clip(RoundedCornerShape(18.dp))) { page ->
            AdvertBanner(ads[page], "SPONSORED · ${page + 1}/${ads.size}") { onOpen(ads[page]) }
        }
        if (ads.size > 1) Row(Modifier.fillMaxWidth().padding(top = 10.dp), horizontalArrangement = Arrangement.Center) {
            val on = if (onDark) Color.White else Color(0xFF1A1A2E)
            ads.indices.forEach { i ->
                val w by animateDpAsState(if (i == pager.currentPage) 20.dp else 7.dp, label = "dot")
                Box(Modifier.padding(horizontal = 3.dp).size(w, 7.dp).clip(RoundedCornerShape(9.dp))
                    .background(if (i == pager.currentPage) on else on.copy(alpha = .35f))
                    .clickable { scope.launch { pager.animateScrollToPage(i) } })
            }
        }
    }
}

/** One banner in its studio template: split, photo, card or deal (a photo design without a photo falls back to split). */
@Composable
fun AdvertBanner(ad: Advert, label: String, onClick: () -> Unit) {
    val layout = if (ad.layout == "photo" && ad.imageUrl.isNullOrBlank()) "split" else ad.layout
    val ink = if (layout == "photo") Color.White else Color(ad.ink)
    val type = ad.businessType ?: ad.category
    Box(Modifier.fillMaxWidth().height(196.dp).background(Brush.linearGradient(listOf(Color(ad.colorA), Color(ad.colorB))))
        .clickable(onClick = onClick).semantics { contentDescription = "Banner: ${ad.title}" }) {
        when (layout) {
            "photo" -> {
                BannerImage(ad, type, Modifier.fillMaxSize(), RoundedCornerShape(0.dp))
                Box(Modifier.fillMaxSize().background(Brush.verticalGradient(0.25f to Color.Black.copy(alpha = .05f), 1f to Color(ad.colorA).copy(alpha = .93f))))
                Box(Modifier.align(Alignment.TopEnd).padding(14.dp)) { BadgeChip(ad) }
                Column(Modifier.align(Alignment.BottomStart).fillMaxWidth().padding(16.dp)) { Words(ad, ink, 1f); BottomRow(ad, ink, 17) }
            }
            "card" -> {
                BannerImage(ad, type, Modifier.align(Alignment.CenterEnd).fillMaxWidth(.4f).fillMaxHeight(), RoundedCornerShape(topStart = 40.dp, bottomStart = 40.dp))
                // Narrow text column: price on its own line, button underneath, so long prices (K2,850,000) are never cut.
                Column(Modifier.align(Alignment.TopStart).fillMaxWidth(.58f).padding(start = 16.dp, top = 34.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    BadgeChip(ad); Words(ad, ink, 1f)
                    Text(ad.priceLine(), color = ink, fontWeight = FontWeight.ExtraBold, fontSize = 16.sp, maxLines = 1)
                }
                if (ad.showsButton) Box(Modifier.align(Alignment.BottomStart).padding(start = 16.dp, bottom = 14.dp)) { CtaPill(ad) }
            }
            "deal" -> {
                BannerImage(ad, type, Modifier.align(Alignment.BottomEnd).padding(end = 14.dp, bottom = 52.dp).size(96.dp)
                    .border(3.dp, Color.White.copy(alpha = .7f), RoundedCornerShape(16.dp)), RoundedCornerShape(16.dp))
                if (ad.badge.isNotBlank()) Box(Modifier.align(Alignment.TopEnd).padding(top = 8.dp, end = 10.dp).size(70.dp).rotate(-10f)
                    .background(Color(ad.accent), CircleShape).padding(6.dp), contentAlignment = Alignment.Center) {
                    Text(ad.badge, color = Color(ad.accentInk), fontWeight = FontWeight.Black, fontSize = if (ad.badge.length > 6) 11.sp else 17.sp,
                        textAlign = TextAlign.Center, lineHeight = 13.sp)
                }
                Column(Modifier.align(Alignment.TopStart).padding(start = 16.dp, top = 36.dp)) { Words(ad, ink, .62f) }
                Box(Modifier.align(Alignment.BottomStart).fillMaxWidth().padding(16.dp)) { BottomRow(ad, ink, 22) }
            }
            else -> {
                BannerImage(ad, type, Modifier.align(Alignment.TopEnd).padding(top = 30.dp, end = 16.dp).size(96.dp)
                    .border(3.dp, Color.White.copy(alpha = .55f), CircleShape), CircleShape)
                Box(Modifier.align(Alignment.TopEnd).padding(top = 26.dp, end = 12.dp)) { BadgeChip(ad) }
                Column(Modifier.align(Alignment.BottomStart).fillMaxWidth().padding(16.dp)) { Words(ad, ink, .62f); BottomRow(ad, ink, 17) }
            }
        }
        Text(label, color = Color.White, fontSize = 10.sp, fontWeight = FontWeight.ExtraBold,
            modifier = Modifier.padding(start = 14.dp, top = 12.dp).background(Color.Black.copy(alpha = .28f), RoundedCornerShape(6.dp)).padding(horizontal = 8.dp, vertical = 3.dp))
    }
}

@Composable
private fun BannerImage(ad: Advert, type: String, modifier: Modifier, shape: androidx.compose.ui.graphics.Shape) {
    Box(modifier.clip(shape).background(Color.White.copy(alpha = .18f)), contentAlignment = Alignment.Center) {
        if (!ad.imageUrl.isNullOrBlank()) coil3.compose.AsyncImage(ad.imageUrl, null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
        else Icon(advertIcon(type), null, tint = if (ad.layout == "card") Color(ad.ink) else Color.White, modifier = Modifier.size(42.dp))
    }
}

@Composable
private fun BadgeChip(ad: Advert) {
    if (ad.badge.isBlank()) return
    Text(ad.badge, color = Color(ad.accentInk), fontWeight = FontWeight.Black, fontSize = 11.sp,
        modifier = Modifier.background(Color(ad.accent), RoundedCornerShape(50)).padding(horizontal = 9.dp, vertical = 4.dp))
}

@Composable
private fun Words(ad: Advert, ink: Color, width: Float) {
    Text(ad.title, color = ink, fontSize = 18.sp, fontWeight = FontWeight.ExtraBold, lineHeight = 21.sp, maxLines = 2, overflow = TextOverflow.Ellipsis,
        modifier = Modifier.fillMaxWidth(width))
    if (ad.seller.isNotBlank()) Text(ad.seller, color = ink.copy(alpha = .9f), fontSize = 11.5.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
        modifier = Modifier.fillMaxWidth(width))
}

@Composable
private fun BottomRow(ad: Advert, ink: Color, priceSize: Int) {
    Row(Modifier.fillMaxWidth().padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(ad.priceLine(), color = ink, fontWeight = FontWeight.ExtraBold, fontSize = priceSize.sp, modifier = Modifier.weight(1f), maxLines = 1)
        if (ad.showsButton) CtaPill(ad)
    }
}

@Composable
private fun CtaPill(ad: Advert) {
    Text(ad.cta, color = Color(ad.accentInk), fontWeight = FontWeight.ExtraBold, fontSize = 12.sp, maxLines = 1,
        modifier = Modifier.background(Color(ad.accent), RoundedCornerShape(50)).padding(horizontal = 14.dp, vertical = 7.dp))
}

