package selo.Nachipa01.ui.screens.seller

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.AutoAwesome
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.launch
import selo.Nachipa01.domain.EnhancedPhoto
import selo.Nachipa01.domain.Fashion
import selo.Nachipa01.domain.FashionDraft
import selo.Nachipa01.domain.FashionInfo
import selo.Nachipa01.domain.FashionStudio
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.components.*
import selo.Nachipa01.ui.theme.Selo

/**
 * Fashion Creation Studio for one product: pick the photos, who it's for and the product type, optionally tell the AI
 * what you want ("premium advert with 15% off"), then edit the draft. Brand and material come back as suggestions you
 * must confirm. Make catalogue versions of a photo (your original is kept). Nothing changes on the listing until you
 * tap Apply; "Create advert" opens the Ad Studio with the fashion templates.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun FashionStudioScreen(listingId: String, onDismiss: () -> Unit, onApplied: (String) -> Unit) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    val clip = LocalClipboardManager.current
    var photos by remember { mutableStateOf<List<String>>(emptyList()) }
    val chosen = remember { mutableStateListOf<String>() }
    var listingTitle by remember { mutableStateOf("") }
    var audience by remember { mutableStateOf<String?>(null) }
    var department by remember { mutableStateOf<String?>(null) }
    var productType by remember { mutableStateOf<String?>(null) }
    var settings by remember { mutableStateOf(selo.Nachipa01.domain.FashionSettings()) }
    var instruction by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var draft by remember { mutableStateOf<FashionDraft?>(null) }
    var title by remember { mutableStateOf("") }
    var description by remember { mutableStateOf("") }
    var tags by remember { mutableStateOf("") }
    var brand by remember { mutableStateOf("") }; var brandOk by remember { mutableStateOf(false) }
    var material by remember { mutableStateOf("") }; var materialOk by remember { mutableStateOf(false) }
    var enhanced by remember { mutableStateOf<List<EnhancedPhoto>>(emptyList()) }
    var mainPhoto by remember { mutableStateOf<String?>(null) }
    var enhancedFrom by remember { mutableStateOf<String?>(null) }   // the seller's photo the catalogue versions were made from
    var keepBackground by remember { mutableStateOf(false) }          // "Keep my background" shows only the sharpened original
    var comparing by remember { mutableStateOf<EnhancedPhoto?>(null) }

    LaunchedEffect(Unit) { runCatching { app.backend.fashionSettings() }.onSuccess { settings = it } }
    LaunchedEffect(listingId) {
        runCatching { app.backend.listing(listingId) }.getOrNull()?.let { l ->
            listingTitle = l.title
            photos = (listOfNotNull(l.thumbUrl) + l.photoUrls).filter { it.isNotBlank() }.distinct() // the server checks each one is from our own storage
            chosen.addAll(photos.take(4))
            l.fashion?.let { f -> audience = f.audience; department = f.department; productType = f.productType }
        }
    }

    Dialog(onDismiss, DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(Modifier.fillMaxSize(), color = Selo.Surface) {
            Column {
                SeloHeader("Fashion Creation Studio", listingTitle, onBack = onDismiss)
                Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text("1 · Photos", fontWeight = FontWeight.ExtraBold)
                    Text("The AI uses your photos as the truth. Choose up to 4: front, back, close-ups and labels help.", color = Selo.Mute, fontSize = 12.sp)
                    if (photos.isEmpty()) NoteBox("This listing has no photos yet. Add photos to the listing first.", Tone.WARN)
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        photos.forEach { p ->
                            val on = p in chosen
                            Box(Modifier.size(76.dp).clip(RoundedCornerShape(10.dp)).border(if (on) 3.dp else 1.dp, if (on) Selo.Red else Color(0xFFCBD5E1), RoundedCornerShape(10.dp))
                                .clickable { if (on) chosen.remove(p) else if (chosen.size < 4) chosen.add(p) }) {
                                coil3.compose.AsyncImage(p, null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
                                if (on) Icon(Icons.Outlined.CheckCircle, null, tint = Selo.Red, modifier = Modifier.align(Alignment.TopEnd).padding(4.dp).background(Color.White, RoundedCornerShape(50)))
                            }
                        }
                    }
                    Text("2 · Who is it for?", fontWeight = FontWeight.ExtraBold)
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Fashion.AUDIENCES.forEach { (id, label) -> SeloChip(label, audience == id) { audience = id } }
                    }
                    Text("3 · Product type", fontWeight = FontWeight.ExtraBold)
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) { Fashion.DEPARTMENTS.forEach { (id, label) -> SeloChip(label, department == id) { department = id; productType = null } } }
                    department?.let { d -> FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        settings.types(d).forEach { t -> SeloChip(t, productType == t) { productType = t } } } }
                    Text("4 · Tell the AI what you want (optional)", fontWeight = FontWeight.ExtraBold)
                    SeloField("e.g. Create a premium advert with a 15% discount", instruction, { instruction = it.take(200) }, singleLine = false)
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        FashionStudio.PROMPTS.forEach { p -> SeloChip(p, instruction == p) { instruction = p } }
                    }
                    PrimaryButton(if (draft == null) "Create with AI" else "Create again", loading = busy == "analyse", enabled = chosen.isNotEmpty() && busy == null) {
                        busy = "analyse"; error = null
                        scope.launch {
                            runCatching { app.backend.fashionAnalyze(listingId, chosen.toList(), audience, productType, instruction.ifBlank { null }) }
                                .onSuccess { d -> draft = d; title = d.title; description = d.description; tags = (d.tags + d.keywords).distinct().take(8).joinToString(", ")
                                    brand = d.brandSuggestion ?: ""; brandOk = false; material = d.materialSuggestion ?: ""; materialOk = false
                                    d.audience?.let { if (audience == null) audience = it }; d.department?.let { if (department == null) department = it }; d.productType?.let { if (productType == null) productType = it } }
                                .onFailure { error = it.message ?: "The AI couldn't finish. Try again." }
                            busy = null
                        }
                    }
                    ErrorText(error)

                    draft?.let { d ->
                        HorizontalDivider()
                        Row(verticalAlignment = Alignment.CenterVertically) { Icon(Icons.Outlined.AutoAwesome, null, tint = Selo.Purple); Text("  Your draft — edit anything", fontWeight = FontWeight.ExtraBold) }
                        SeloField("Title", title, { title = it.take(80) })
                        SeloField("Description", description, { description = it.take(1200) }, singleLine = false)
                        if (d.features.isNotEmpty()) Text("Features: " + d.features.joinToString(" · "), fontSize = 13.sp)
                        if (d.colours.isNotEmpty()) Text("Colours seen: " + d.colours.joinToString(", ") + (if (d.patterns.isNotEmpty()) " · " + d.patterns.joinToString(", ") else ""), fontSize = 13.sp)
                        if (d.style.isNotEmpty() || d.occasion.isNotEmpty()) Text("Style: " + (d.style + d.occasion).joinToString(", "), fontSize = 13.sp)
                        SeloField("Tags & keywords (comma separated)", tags, { tags = it.take(240) })
                        if (d.brandSuggestion != null || d.materialSuggestion != null) {
                            Column(Modifier.fillMaxWidth().background(Color(0xFFFFFBEB), RoundedCornerShape(12.dp)).padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                Text("Please confirm", fontWeight = FontWeight.ExtraBold, color = Selo.AmberDark)
                                Text("The AI isn't sure about these. They're only saved if you tick them.", fontSize = 12.sp)
                                if (d.brandSuggestion != null) { SeloField("Brand (as on the label)", brand, { brand = it.take(40) })
                                    Row(verticalAlignment = Alignment.CenterVertically) { Checkbox(brandOk, { brandOk = it }); Text("The brand is correct", fontSize = 13.sp) } }
                                if (d.materialSuggestion != null) { SeloField("Material", material, { material = it.take(60) })
                                    Row(verticalAlignment = Alignment.CenterVertically) { Checkbox(materialOk, { materialOk = it }); Text("I'm sure of the material", fontSize = 13.sp) } }
                            }
                        }
                        if (d.removed.isNotEmpty()) NoteBox("We left out: ${d.removed.joinToString(", ")}. A photo can't prove these. Add them yourself only if they're true.", Tone.INFO)
                        Text("Social posts", fontWeight = FontWeight.Bold)
                        listOf("WhatsApp" to d.whatsapp, "Facebook" to d.facebook, "TikTok" to (d.tiktok + d.hashtags.joinToString("") { " #$it" })).filter { it.second.isNotBlank() }.forEach { (n, t) ->
                            Row(Modifier.fillMaxWidth().background(Color.White, RoundedCornerShape(10.dp)).padding(10.dp), verticalAlignment = Alignment.Top) {
                                Column(Modifier.weight(1f)) { Text(n, fontWeight = FontWeight.Bold, fontSize = 12.sp, color = Selo.Mute); Text(t, fontSize = 13.sp) }
                                IconButton({ clip.setText(AnnotatedString(t)); app.toast.value = "$n post copied" }) { Icon(Icons.Outlined.ContentCopy, "Copy $n post") }
                            }
                        }
                    }

                    HorizontalDivider()
                    Text("5 · Catalogue photos (optional)", fontWeight = FontWeight.ExtraBold)
                    Text("Clean backgrounds and sharper detail from your own photo. Colours are left as they are; your original is kept.", color = Selo.Mute, fontSize = 12.sp)
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        SeloChip("Clean background", !keepBackground) { keepBackground = false }; SeloChip("Keep my background", keepBackground) { keepBackground = true }
                    }
                    OutlineButton(if (enhanced.isEmpty()) "Make catalogue photos" else "Make them again") {
                        val p = chosen.firstOrNull() ?: return@OutlineButton
                        busy = "enhance"; error = null
                        scope.launch { runCatching { app.backend.fashionEnhance(listingId, p) }.onSuccess { enhanced = it; enhancedFrom = p }.onFailure { error = it.message }; busy = null }
                    }
                    if (busy == "enhance") LinearProgressIndicator(Modifier.fillMaxWidth(), color = Selo.Red)
                    if (enhanced.isNotEmpty()) FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        enhanced.filter { (it.id == "sharpened") == keepBackground }.ifEmpty { enhanced }.forEach { e ->
                            val on = mainPhoto == e.url
                            Column(Modifier.width(150.dp).clickable(onClickLabel = "Compare with your photo") { comparing = e }) {
                                // shown whole (never cropped), exactly as buyers will see it on a card
                                selo.Nachipa01.ui.components.ProductImage(e.url, e.label, Modifier.size(150.dp).clip(RoundedCornerShape(10.dp))
                                    .border(if (on) 3.dp else 1.dp, if (on) Selo.Red else Color(0xFFCBD5E1), RoundedCornerShape(10.dp)), selo.Nachipa01.ui.components.Backdrop.LIGHT)
                                Text((if (on) "✓ Main photo · " else "") + e.label, fontSize = 11.sp, fontWeight = if (on) FontWeight.Bold else FontWeight.Normal)
                                Text("Tap to compare", color = Selo.Mute, fontSize = 10.sp)
                            }
                        }
                    }
                }
                Row(Modifier.padding(start = 16.dp, end = 16.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    TextButton({ onDismiss(); app.navRequest.value = "fashionPreviews/$listingId" }) { Text("Colour & size previews", color = Selo.Red, fontWeight = FontWeight.Bold) }
                    TextButton({ onDismiss(); app.navRequest.value = "realad/$listingId" }) { Text("Realistic AI ad", color = Selo.Red, fontWeight = FontWeight.Bold) }
                }
                Row(Modifier.padding(16.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    OutlinedButton({ onDismiss(); app.navRequest.value = "adstudio/$listingId" }, Modifier.weight(1f).height(52.dp), shape = RoundedCornerShape(50)) {
                        Text("Create advert", color = Selo.Red, fontWeight = FontWeight.Bold) }
                    Button({
                        busy = "apply"; error = null
                        scope.launch {
                            runCatching { app.backend.fashionApply(listingId, title.ifBlank { listingTitle }, description, tags.split(",").map { it.trim() }.filter { it.isNotBlank() },
                                FashionInfo(audience, department, productType, brand.ifBlank { null }, material.ifBlank { null }), brandOk, materialOk, mainPhoto) }
                                .onSuccess { onApplied("Saved to ${title.ifBlank { listingTitle }}") }.onFailure { error = it.message }
                            busy = null
                        }
                    }, Modifier.weight(1f).height(52.dp), enabled = busy == null && (draft != null || mainPhoto != null), shape = RoundedCornerShape(50),
                        colors = ButtonDefaults.buttonColors(containerColor = Selo.Red)) { Text("Apply to listing", fontWeight = FontWeight.ExtraBold) }
                }
            }
        }
    }
    comparing?.let { e ->
        selo.Nachipa01.ui.components.CompareScreen(enhancedFrom ?: chosen.firstOrNull() ?: e.url, e.url, listingTitle.ifBlank { "Your product" }, e.label, { comparing = null },
            useLabel = "Use as main photo", onUse = { mainPhoto = e.url; comparing = null },
            onRestore = { mainPhoto = null; comparing = null },
            onRegenerate = { val p = enhancedFrom ?: return@CompareScreen; comparing = null; busy = "enhance"; error = null
                scope.launch { runCatching { app.backend.fashionEnhance(listingId, p) }.onSuccess { enhanced = it }.onFailure { error = it.message }; busy = null } })
    }
}
