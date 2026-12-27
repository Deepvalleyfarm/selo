package selo.Nachipa01.ui.screens.seller

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.net.Uri
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.PlayerView
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.segmentation.subject.SubjectSegmentation
import com.google.mlkit.vision.segmentation.subject.SubjectSegmenterOptions
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject
import selo.Nachipa01.domain.Fees
import selo.Nachipa01.domain.adstudio.*
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.components.*
import selo.Nachipa01.ui.theme.Selo
import java.io.File

/**
 * Selo AI Ad Studio — commercial animated ads made entirely on the phone. Selo AI art-directs a first design from the
 * product; the seller tries styles, backgrounds, camera moves, effects, text layouts and fonts with an instant live
 * preview, then renders the video on the phone and puts it on the listing. Designs are saved and can be edited later.
 */
private const val PREVIEW_LONG_SIDE = 720

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun AdStudioScreen(listingId: String, onBack: () -> Unit) {
    val app = LocalAppState.current
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var status by remember { mutableStateOf<String?>("Selo AI is preparing your studio…") }
    var listing by remember { mutableStateOf<selo.Nachipa01.data.model.Listing?>(null) }
    var photos by remember { mutableStateOf<List<Bitmap>>(emptyList()) }
    var extraUris by remember { mutableStateOf<List<String>>(emptyList()) }
    var assets by remember { mutableStateOf<AdAssets?>(null) }
    var design by remember { mutableStateOf<AdDesign?>(null) }
    var restored by remember { mutableStateOf(false) }
    var tab by rememberSaveable { mutableIntStateOf(0) }
    var shotSel by remember { mutableIntStateOf(0) }
    var time by remember { mutableFloatStateOf(0f) }
    var playing by remember { mutableStateOf(true) }
    var exportProgress by remember { mutableStateOf<Float?>(null) }
    var result by remember { mutableStateOf<AdExporter.Result?>(null) }
    var note by remember { mutableStateOf<String?>(null) }
    // Car dealers: "vehicle:<id>" opens the studio on a car from the dealer's stock, with the car templates.
    val vehicleId = listingId.removePrefix("vehicle:").takeIf { listingId.startsWith("vehicle:") }
    var car by remember { mutableStateOf<CarAdDirector.Car?>(null) }
    // Real estate: "property:<id>" opens the studio on one of the seller's properties, with the real estate templates.
    val propertyId = listingId.removePrefix("property:").takeIf { listingId.startsWith("property:") }
    var property by remember { mutableStateOf<PropertyAdDirector.Property?>(null) }
    // Template family for ordinary listings: from the item, then the seller profile it's posted from; the seller can switch.
    var family by rememberSaveable { mutableStateOf<String?>(null) }
    // Fashion templates the back office switched off (never all of them).
    var offTemplates by remember { mutableStateOf<Set<String>>(emptySet()) }
    LaunchedEffect(family) { if (family == SeloAiDirector.Family.FASHION.name) runCatching { app.backend.fashionSettings() }.onSuccess { offTemplates = it.disabledTemplates } }

    suspend fun rebuildAssets(bitmaps: List<Bitmap>) {
        status = if (propertyId != null) "Selo AI is preparing your photos…" else "Selo AI is cutting out your product…"
        val cuts = if (propertyId != null) bitmaps.map { null } else cutouts(ctx, bitmaps)   // property photos are never cut out
        assets = withContext(Dispatchers.Default) { AdAssets(bitmaps, cuts) }
        status = null
    }

    // Load the listing, its photos, the saved design (phone first, then the one stored with the listing), cut-outs.
    // Any failure, or a load that takes over a minute, ends in a plain message with "Try again" (never an endless spinner).
    var loadTry by remember { mutableIntStateOf(0) }
    LaunchedEffect(listingId, loadTry) {
        status = "Selo AI is preparing your studio…"
        val finished = runCatching { kotlinx.coroutines.withTimeoutOrNull(60_000) { run load@{
        if (propertyId != null) {
            @Suppress("UNCHECKED_CAST") val pm = runCatching { app.backend.property("re_listing", mapOf("id" to propertyId)) as Map<String, Any?> }.getOrNull().orEmpty()
            if (pm.isEmpty() || pm["owner"] != true) { status = "Couldn't open this property. Check your connection and try again."; return@load }
            val p = PropertyAdDirector.fromListing(pm, ::adMoney).also { property = it }
            val saved = AdDraftStore.load(ctx, listingId)
            extraUris = saved?.second.orEmpty()
            @Suppress("UNCHECKED_CAST") val shots = ((pm["media"] as? Map<String, Any?>)?.get("photos") as? List<Map<String, Any?>>).orEmpty()
            val bitmaps = withContext(Dispatchers.IO) { shots.mapNotNull { it["url"] as? String }.take(5).mapNotNull { loadUrl(it) } + extraUris.mapNotNull { loadUri(ctx, Uri.parse(it)) } }
            photos = bitmaps
            if (bitmaps.isEmpty()) { status = "Add photos of your property to start."; return@load }
            design = saved?.first?.takeIf { it.text.isProperty }?.also { restored = true } ?: PropertyAdDirector.design(p, bitmaps.size)
            rebuildAssets(bitmaps); return@load
        }
        if (vehicleId != null) {
            val v = runCatching { app.backend.auto("auto_vehicle", mapOf("id" to vehicleId)) as? Map<*, *> }.getOrNull()
            @Suppress("UNCHECKED_CAST") val vm = (v as? Map<String, Any?>).orEmpty()
            if (vm.isEmpty()) { status = "Couldn't open this car. Check your connection and try again."; return@load }
            val c = CarAdDirector.fromVehicle(vm, ::adMoney).also { car = it }
            val saved = AdDraftStore.load(ctx, listingId)
            extraUris = saved?.second.orEmpty()
            @Suppress("UNCHECKED_CAST") val originals = ((vm["media"] as? Map<String, Any?>)?.get("originals") as? List<Map<String, Any?>>).orEmpty()
            val urls = originals.mapNotNull { it["url"] as? String }
            val bitmaps = withContext(Dispatchers.IO) { urls.take(5).mapNotNull { loadUrl(it) } + extraUris.mapNotNull { loadUri(ctx, Uri.parse(it)) } }
            photos = bitmaps
            if (bitmaps.isEmpty()) { status = "Add a photo of your car to start."; return@load }
            design = saved?.first?.also { restored = true } ?: CarAdDirector.design(c, bitmaps.size)
            rebuildAssets(bitmaps); return@load
        }
        val l = runCatching { app.backend.listing(listingId) }.getOrNull()
        listing = l
        val sellerProfile = runCatching { app.backend.auto("seller_profiles")["active"] as? String }.getOrNull()
        val fam = SeloAiDirector.familyOf(l?.category ?: "", l?.title ?: "", sellerProfile)
        if (family == null) family = fam.name
        val saved = AdDraftStore.load(ctx, listingId)
        extraUris = saved?.second.orEmpty()
        val urls = (l?.photoUrls.orEmpty().ifEmpty { listOfNotNull(l?.thumbUrl) })
        val bitmaps = withContext(Dispatchers.IO) { urls.take(6).mapNotNull { loadUrl(it) } + extraUris.mapNotNull { loadUri(ctx, Uri.parse(it)) } }
        photos = bitmaps
        if (bitmaps.isEmpty()) { status = "Add a photo of your product to start."; return@load }
        val serverDesign = if (saved == null) runCatching { app.backend.motion("motion_localDesign", mapOf("listingId" to listingId))["design"] as? String }.getOrNull() else null
        design = (saved?.first ?: serverDesign?.let { runCatching { AdDesign.fromJson(JSONObject(it)) }.getOrNull() })?.also { restored = true }
            ?: l.directed(bitmaps.size, app.session.value?.storeName ?: l?.sellerName ?: "", fam)
        rebuildAssets(bitmaps)
    }; true } }
        if (finished.isFailure || finished.getOrNull() == null) { if (design == null || assets == null) status = "Couldn't load your photos. Check your connection and try again." }
    }
    // Auto-save every change (debounced): designs can be reopened and edited later.
    LaunchedEffect(design, extraUris) { val d = design ?: return@LaunchedEffect; delay(700); AdDraftStore.save(ctx, listingId, d, extraUris) }
    // Real-time preview clock.
    LaunchedEffect(playing, design?.totalSeconds) {
        val total = design?.totalSeconds ?: return@LaunchedEffect
        if (!playing) return@LaunchedEffect
        var last = 0L
        while (true) { withFrameNanos { now -> if (last != 0L) time = (time + (now - last) / 1e9f) % total; last = now } }
    }

    val pick = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(4)) { uris ->
        if (uris.isEmpty()) return@rememberLauncherForActivityResult
        uris.forEach { runCatching { ctx.contentResolver.takePersistableUriPermission(it, Intent.FLAG_GRANT_READ_URI_PERMISSION) } }
        scope.launch {
            val added = withContext(Dispatchers.IO) { uris.mapNotNull { u -> loadUri(ctx, u)?.let { u.toString() to it } } }
            if (added.isEmpty()) return@launch
            extraUris = extraUris + added.map { it.first }
            photos = photos + added.map { it.second }
            design = design?.let { d -> d.copy(shots = d.shots + added.indices.map { i -> AdShot(photos.size - added.size + i, AdCatalogue.CAMERA[(d.shots.size + i) % 6].id, seconds = 3.5f) }) }
            rebuildAssets(photos)
        }
    }

    fun update(jump: Float? = null, f: AdDesign.() -> AdDesign) { design = design?.f(); if (jump != null) time = jump.coerceIn(0f, (design?.totalSeconds ?: 1f) - 0.05f) }

    Column(Modifier.fillMaxSize().background(Color(0xFF0F0F14))) {
        SeloHeader("Selo AI Ad Studio", car?.fullName?.ifBlank { null } ?: property?.title?.ifBlank { null } ?: listing?.title ?: "Animated ad", onBack = onBack)
        // Cloud tools for product listings: a realistic AI ad from the seller's own photos/video, and colour & size previews for fashion.
        if (vehicleId == null && propertyId == null && listingId.isNotBlank()) Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 12.dp, vertical = 6.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            AssistChip({ app.navRequest.value = "realad/$listingId" }, { Text("Realistic AI ad", color = Color.White) },
                leadingIcon = { Icon(Icons.Outlined.AutoAwesome, null, tint = Selo.Amber) })
            if (listing?.hasVariants == true) AssistChip({ app.navRequest.value = "fashionPreviews/$listingId" }, { Text("Colour & size previews", color = Color.White) },
                leadingIcon = { Icon(Icons.Outlined.Palette, null, tint = Selo.Amber) })
        }
        val d = design; val a = assets
        if (result != null && d != null) { ResultView(result!!, listingId, vehicleId, propertyId, d, onEdit = { result = null; playing = true }, onDone = onBack); return@Column }
        if (d == null || a == null) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.padding(24.dp)) {
                    if (photos.isEmpty() && status?.startsWith("Add") == true) { Text(status!!, color = Color.White); Spacer(Modifier.height(12.dp)); PrimaryButton("Add photos") { pick.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) } }
                    else if (status?.startsWith("Couldn't") == true) { Text(status!!, color = Color.White, fontSize = 14.sp); Spacer(Modifier.height(12.dp)); PrimaryButton("Try again") { loadTry++ } }
                    else { CircularProgressIndicator(color = Selo.Red); Spacer(Modifier.height(12.dp)); Text(status ?: "", color = Color.White, fontSize = 13.sp) }
                }
            }
            return@Column
        }
        // ---------------- live preview
        Box(Modifier.fillMaxWidth().weight(0.46f).padding(top = 8.dp), contentAlignment = Alignment.Center) {
            AdPreview(d, a, time, Modifier.fillMaxHeight().clip(RoundedCornerShape(14.dp)).clickable { playing = !playing })
            if (!playing) Icon(Icons.Outlined.PlayCircle, "Play", tint = Color.White, modifier = Modifier.size(56.dp))
        }
        Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            IconButton({ playing = !playing }) { Icon(if (playing) Icons.Outlined.PauseCircle else Icons.Outlined.PlayCircle, if (playing) "Pause" else "Play", tint = Color.White) }
            Slider(time, { time = it; playing = false }, valueRange = 0f..d.totalSeconds, modifier = Modifier.weight(1f),
                colors = SliderDefaults.colors(thumbColor = Selo.Red, activeTrackColor = Selo.Red))
            Text("%.1fs".format(d.totalSeconds), color = Color.White, fontSize = 12.sp)
        }
        if (restored) Text("Your saved design — keep editing or pick a Selo AI style.", color = Color(0xFFB4B4C0), fontSize = 11.sp, modifier = Modifier.padding(horizontal = 16.dp))
        // ---------------- controls
        val tabs = listOf("Selo AI", "Background", "Motion", "Effects", "Text", "Look & format")
        ScrollableTabRow(tab, edgePadding = 8.dp, containerColor = Color(0xFF16161D), contentColor = Color.White) {
            tabs.forEachIndexed { i, t -> Tab(tab == i, { tab = i }, text = { Text(t, fontSize = 13.sp, fontWeight = if (tab == i) FontWeight.Bold else FontWeight.Normal) }) }
        }
        Column(Modifier.weight(0.54f).fillMaxWidth().background(Color.White).verticalScroll(rememberScrollState()).padding(14.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            when (tab) {
                0 -> if (property != null) PropertyStylesTab(d, a, property!!) { ps -> update(0.2f) { PropertyAdDirector.restyle(this, ps, property!!) }; restored = false }
                    else if (car != null) CarStylesTab(d, a, car!!) { cs -> update(0.2f) { CarAdDirector.restyle(this, cs, car!!) }; restored = false }
                    else StylesTab(d, a, listing, SeloAiDirector.Family.valueOf(family ?: "GENERAL"), { family = it.name }, offTemplates) { s -> update(0.2f) { SeloAiDirector.restyle(this, s) }; restored = false }
                1 -> if (property != null || d.text.isProperty) {
                    Text("Property photos are shown whole and full-frame, exactly as you took them — never cut out or placed on a drawn scene. Each photo is one shot; the ad pans gently across it.",
                        color = Selo.Mute, fontSize = 12.sp)
                    OutlineButton("Add more photos") { pick.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }
                } else {
                    val carMode = car != null || d.text.isCar
                    if (carMode) Group("Car scenes") { Chips(AdCatalogue.CAR_SCENES, d.scene) { id -> update { copy(scene = id, shots = shots.map { it.copy(scene = null) }) } } }
                    Group(if (carMode) "More scenes" else "Scene") { Chips(AdCatalogue.SCENES.filter { s -> !carMode || AdCatalogue.CAR_SCENES.none { it.id == s.id } }, d.scene) { id -> update { copy(scene = id, shots = shots.map { it.copy(scene = null) }) } } }
                    if (d.scene in listOf("colour", "gradient", "poster", "spotlight", "fresh", "party", "sunburst", "showroom_floor", "road", "night_city")) {
                        Group("Colour") { Swatches(d.sceneColour) { c -> update { copy(sceneColour = c) } } }
                        Group("Second colour") { Swatches(d.sceneColour2) { c -> update { copy(sceneColour2 = c) } } }
                    }
                    Text(if (a.hasCutout) "✓ Selo AI cut your product out of the photo, so any scene works." else "Your photo shows as a framed card on the scene. For a clean cut-out, use a photo with the product on a plain background.",
                        color = Selo.Mute, fontSize = 12.sp)
                    OutlineButton("Add more photos") { pick.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }
                }
                2 -> {
                    Group("Shots") {
                        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            d.shots.forEachIndexed { i, s -> ShotThumb(a, s.source, i + 1, i == shotSel) { shotSel = i; update(d.shots.take(i).sumOf { it.seconds.toDouble() }.toFloat() + 0.3f) { this } } }
                            if (d.shots.size < 6) Box(Modifier.size(64.dp).border(1.dp, Selo.Line, RoundedCornerShape(10.dp)).clickable {
                                update { copy(shots = shots + AdShot((shots.size) % a.sources.size, AdCatalogue.CAMERA[shots.size % 6].id, seconds = 3.5f)) } }, contentAlignment = Alignment.Center) { Icon(Icons.Outlined.Add, "Add shot") }
                        }
                    }
                    val sel = shotSel.coerceIn(0, d.shots.lastIndex); val s = d.shots[sel]
                    Group("Camera move — shot ${sel + 1}") { Chips(AdCatalogue.CAMERA, s.camera) { id -> update(d.shots.take(sel).sumOf { it.seconds.toDouble() }.toFloat() + 0.1f) { copy(shots = shots.mapIndexed { i, x -> if (i == sel) x.copy(camera = id) else x }) } } }
                    Group("Photo for this shot") { Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        a.sources.indices.forEach { si -> ShotThumb(a, si, null, si == s.source) { update { copy(shots = shots.mapIndexed { i, x -> if (i == sel) x.copy(source = si) else x }) } } } } }
                    Group("Shot length: %.1f s".format(s.seconds)) { Slider(s.seconds, { v -> update { copy(shots = shots.mapIndexed { i, x -> if (i == sel) x.copy(seconds = v) else x }) } }, valueRange = 2f..8f,
                        colors = SliderDefaults.colors(thumbColor = Selo.Red, activeTrackColor = Selo.Red)) }
                    if (d.shots.size > 1) TextButton({ update { copy(shots = shots.filterIndexed { i, _ -> i != sel }) }; shotSel = 0 }) { Text("Remove shot ${sel + 1}", color = Selo.Red) }
                    Group("Transition between shots") { Chips(AdCatalogue.TRANSITIONS, d.transition) { id -> update((d.shots.first().seconds - 0.7f)) { copy(transition = id) } } }
                }
                3 -> {
                    Group("Effects (up to 4)") {
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            AdCatalogue.EFFECTS.forEach { e -> SeloChip(e.label, e.id in d.effects) { update { copy(effects = if (e.id in effects) effects - e.id else if (effects.size < 4) effects + e.id else effects, shots = shots.map { it.copy(effects = emptyList()) }) } } }
                        }
                    }
                    Group("Strength") { Slider(d.intensity, { v -> update { copy(intensity = v) } }, valueRange = 0.4f..1.6f, colors = SliderDefaults.colors(thumbColor = Selo.Red, activeTrackColor = Selo.Red)) }
                }
                4 -> TextTab(d, car != null, property != null) { f -> update(1.6f, f) }
                else -> {
                    Group("Colour look") { Chips(AdCatalogue.LOOKS, d.look) { id -> update { copy(look = id) } } }
                    Group("Format") { Chips(AdCatalogue.ASPECTS, d.aspect) { id -> update { copy(aspect = id) } } }
                    Row(verticalAlignment = Alignment.CenterVertically) { Switch(d.endCard, { v -> update { copy(endCard = v) } }); Spacer(Modifier.width(8.dp)); Text("End card with price and Buy button", fontSize = 13.sp) }
                }
            }
            note?.let { Text(it, color = Selo.Mute, fontSize = 12.sp) }
            exportProgress?.let { p ->
                Text("Selo AI is making your video… ${(p * 100).toInt()}%", fontWeight = FontWeight.SemiBold); LinearProgressIndicator({ p }, Modifier.fillMaxWidth(), color = Selo.Red)
            } ?: PrimaryButton("Create video (%.0f s)".format(d.totalSeconds)) {
                playing = false; exportProgress = 0f; note = null
                scope.launch {
                    runCatching { AdExporter.export(d, a, File(ctx.cacheDir, "ads")) { p -> exportProgress = p } }
                        .onSuccess { result = it }.onFailure { selo.Nachipa01.data.log.ActivityLog.error("ad_export", it.message); note = "This phone couldn't make the video in one go. Try a shorter ad or the Square format." }
                    exportProgress = null
                }
            }
            Text("Made on your phone by Selo AI — no data used until you upload it.", color = Selo.Mute, fontSize = 11.sp)
            if (property != null) Text("Your property is shown as photographed. The facts, price and highlights come from your listing; payment estimates and open-house times appear only if you type them.", color = Selo.Mute, fontSize = 11.sp)
            if (car != null) Text("Your car is shown as photographed. Selo AI only places it on a drawn scene; the specification, price and highlights come from your listing.", color = Selo.Mute, fontSize = 11.sp)
        }
    }
}

/** Selo AI's first design for this listing. */
private fun selo.Nachipa01.data.model.Listing?.directed(sources: Int, brand: String, family: SeloAiDirector.Family): AdDesign {
    val l = this
    val priceK = l?.let { Fees.formatK(it.offerPriceNgwee).replace(" ", "") } ?: ""
    return SeloAiDirector.design(l?.category ?: "", l?.title ?: "", l?.description ?: "", priceK, l?.discountPct ?: 0.0, brand, sources, l?.locationLabel ?: "", family = family)
}

/* ---------------------------------------------------------------- preview */

@Composable
fun AdPreview(design: AdDesign, assets: AdAssets, time: Float, modifier: Modifier = Modifier) {
    val renderer = remember(design, assets) { AdRenderer(design, assets) }
    val (lw, lh) = design.size(PREVIEW_LONG_SIDE)
    Canvas(modifier.aspectRatio(lw / lh.toFloat()).semantics { contentDescription = "Ad preview" }) {
        drawIntoCanvas { c -> val nc = c.nativeCanvas; val s = nc.save(); nc.scale(size.width / lw, size.height / lh); renderer.draw(nc, lw, lh, time); nc.restoreToCount(s) }
    }
}

@Composable
internal fun StylesTab(d: AdDesign, a: AdAssets, l: selo.Nachipa01.data.model.Listing?, family: SeloAiDirector.Family, onFamily: (SeloAiDirector.Family) -> Unit,
                      off: Set<String> = emptySet(), onPick: (SeloAiDirector.Style) -> Unit) {
    val all = remember(l, family, off) { SeloAiDirector.familyStyles(family, l?.category ?: "", l?.title ?: "", off) }
    Text("Template type", fontWeight = FontWeight.Bold, fontSize = 14.sp)
    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        SeloAiDirector.Family.entries.forEach { f -> SeloChip(f.label, f == family) { onFamily(f) } }
    }
    Text("Selo AI picked ${family.noun} templates for this item. Tap a template to try it — your text and photos stay.", color = Selo.Mute, fontSize = 12.sp)
    Group("Recommended") { StyleRow(all.take(3), d, a, onPick) }
    if (all.size > 3) Group("More ${family.noun} templates") { StyleRow(all.drop(3), d, a, onPick) }
}

/** Car prices on adverts are whole amounts: "K185,000", "KES 1,250,000". */
internal fun adMoney(minor: Long, code: String): String {
    val d = Fees.digits(code); var pow = 1L; repeat(d) { pow *= 10 }
    val whole = "%,d".format(java.util.Locale.UK, minor / pow)
    return if (code == "ZMW") "K$whole" else "$code $whole"
}

@Composable
private fun PropertyStylesTab(d: AdDesign, a: AdAssets, p: PropertyAdDirector.Property, onPick: (PropertyAdDirector.PropertyStyle) -> Unit) {
    val all = remember(p) { PropertyAdDirector.styles(p) }
    Text("Real estate templates — listing cards, photo galleries, lightbox headers, open-house cards and agent boards, filled from your listing. Tap one to try it.", color = Selo.Mute, fontSize = 12.sp)
    Group("Best for this property") { PropertyStyleRow(all.take(6), d, a, p, onPick) }
    Group("More property templates") { PropertyStyleRow(all.drop(6), d, a, p, onPick) }
}

@Composable
private fun PropertyStyleRow(styles: List<PropertyAdDirector.PropertyStyle>, d: AdDesign, a: AdAssets, p: PropertyAdDirector.Property, onPick: (PropertyAdDirector.PropertyStyle) -> Unit) {
    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        styles.forEach { ps ->
            val thumb = remember(ps.style.id, d.text.price, d.text.finance, d.text.event, d.shots.firstOrNull()?.source, a) { styleThumb(PropertyAdDirector.restyle(d, ps, p).copy(aspect = "4:5"), a) }
            Column(Modifier.width(120.dp).clickable { onPick(ps) }, horizontalAlignment = Alignment.CenterHorizontally) {
                Image(thumb.asImageBitmap(), ps.style.label, Modifier.size(120.dp, 150.dp).clip(RoundedCornerShape(10.dp)).border(if (d.name == ps.style.label) 3.dp else 0.dp, Selo.Red, RoundedCornerShape(10.dp)), contentScale = ContentScale.Crop)
                Text(ps.style.label, fontSize = 11.sp, fontWeight = FontWeight.SemiBold, maxLines = 2)
            }
        }
    }
}

@Composable
private fun CarStylesTab(d: AdDesign, a: AdAssets, car: CarAdDirector.Car, onPick: (CarAdDirector.CarStyle) -> Unit) {
    val all = remember(car) { CarAdDirector.styles(car) }
    Text("Car dealer templates — showroom heroes, stock pages, dealer sheets and price boards, filled from your car's details. Tap one to try it.", color = Selo.Mute, fontSize = 12.sp)
    Group("Best for this car") { CarStyleRow(all.take(6), d, a, car, onPick) }
    Group("More dealer templates") { CarStyleRow(all.drop(6), d, a, car, onPick) }
}

@Composable
private fun CarStyleRow(styles: List<CarAdDirector.CarStyle>, d: AdDesign, a: AdAssets, car: CarAdDirector.Car, onPick: (CarAdDirector.CarStyle) -> Unit) {
    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        styles.forEach { cs ->
            val thumb = remember(cs.style.id, d.text.price, d.text.finance, d.shots.firstOrNull()?.source, a) { styleThumb(CarAdDirector.restyle(d, cs, car).copy(aspect = "4:5"), a) }
            Column(Modifier.width(120.dp).clickable { onPick(cs) }, horizontalAlignment = Alignment.CenterHorizontally) {
                Image(thumb.asImageBitmap(), cs.style.label, Modifier.size(120.dp, 150.dp).clip(RoundedCornerShape(10.dp)).border(if (d.name == cs.style.label) 3.dp else 0.dp, Selo.Red, RoundedCornerShape(10.dp)), contentScale = ContentScale.Crop)
                Text(cs.style.label, fontSize = 11.sp, fontWeight = FontWeight.SemiBold, maxLines = 2)
            }
        }
    }
}

@Composable
private fun StyleRow(styles: List<SeloAiDirector.Style>, d: AdDesign, a: AdAssets, onPick: (SeloAiDirector.Style) -> Unit) {
    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        styles.forEach { s ->
            val thumb = remember(s.id, d.text, d.shots.firstOrNull()?.source, a) { styleThumb(SeloAiDirector.restyle(d, s).copy(aspect = "9:16"), a) }
            Column(Modifier.width(96.dp).clickable { onPick(s) }, horizontalAlignment = Alignment.CenterHorizontally) {
                Image(thumb.asImageBitmap(), s.label, Modifier.size(96.dp, 170.dp).clip(RoundedCornerShape(10.dp)).border(if (d.name == s.label) 3.dp else 0.dp, Selo.Red, RoundedCornerShape(10.dp)), contentScale = ContentScale.Crop)
                Text(s.label, fontSize = 11.sp, fontWeight = FontWeight.SemiBold, maxLines = 2)
            }
        }
    }
}

private fun styleThumb(d: AdDesign, a: AdAssets): Bitmap {
    val (w, h) = d.size(360); val b = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
    AdRenderer(d, a).draw(android.graphics.Canvas(b), w, h, (if (d.text.isCar || d.text.isProperty) 2.6f else 2.2f).coerceAtMost(d.shots.first().seconds - 0.2f)); return b
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun TextTab(d: AdDesign, forCar: Boolean, forProperty: Boolean, update: (AdDesign.() -> AdDesign) -> Unit) {
    val t = d.text
    fun set(f: AdText.() -> AdText) = update { copy(text = text.f()) }
    if (forProperty || t.isProperty) {
        Group("Property layout") { Chips(AdCatalogue.PROPERTY_LAYOUTS, t.layout) { id -> update { copy(scene = "original", text = text.copy(layout = id)) } } }
        PropertyTextFields(t) { f -> set(f) }
    }
    if (!(forProperty || t.isProperty)) {
    if (forCar || t.isCar) Group("Car layout") { Chips(AdCatalogue.CAR_LAYOUTS, t.layout) { id -> set { copy(layout = id) } } }
    Group(if (forCar || t.isCar) "Other layouts" else "Layout") { Chips(AdCatalogue.LAYOUTS, t.layout) { id -> set { copy(layout = id) } } }
    if (forCar || t.isCar) CarTextFields(t) { f -> set(f) }
    }
    Group("Font") { Chips(AdCatalogue.FONTS, t.font) { id -> set { copy(font = id) } } }
    Group("Text animation") { Chips(AdCatalogue.TEXT_ANIMS, t.anim) { id -> set { copy(anim = id) } } }
    SeloField("Headline", t.headline, { v -> set { copy(headline = v.take(32)) } }, placeholder = "e.g. Crispy goodness")
    SeloField("Description", t.description, { v -> set { copy(description = v.take(110)) } }, singleLine = false)
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        SeloField("Price", t.price, { v -> set { copy(price = v.take(14)) } }, Modifier.weight(1f))
        SeloField("Was (optional)", t.oldPrice, { v -> set { copy(oldPrice = v.take(14)) } }, Modifier.weight(1f))
    }
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        SeloField("Button text", t.cta, { v -> set { copy(cta = v.take(18)) } }, Modifier.weight(1f))
        SeloField("Offer (e.g. -20%)", t.offer, { v -> set { copy(offer = v.take(10)) } }, Modifier.weight(1f))
    }
    SeloField(if (forCar) "Dealer name" else if (forProperty) "Agency / seller name" else "Shop / brand name", t.brand, { v -> set { copy(brand = v.take(28)) } })
    SeloField("Details line (location, phone)", t.details, { v -> set { copy(details = v.take(70)) } })
    Group("Accent colour (headline, price, button)") { Swatches(t.brandColour) { c -> set { copy(brandColour = c) } } }
    Group("Text colour") { Swatches(t.textColour) { c -> set { copy(textColour = c) } } }
    Row(verticalAlignment = Alignment.CenterVertically) { Switch(t.showPrice, { v -> set { copy(showPrice = v) } }); Text("  Show price", fontSize = 13.sp); Spacer(Modifier.width(16.dp))
        Switch(t.showButton, { v -> set { copy(showButton = v) } }); Text(if (forProperty) "  Show button" else "  Show Buy button", fontSize = 13.sp) }
}

/** Property ad fields: badge, open-house time, payment line, facts strip and highlights. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun PropertyTextFields(t: AdText, set: (AdText.() -> AdText) -> Unit) {
    SeloField("Badge (optional)", t.tag, { v -> set { copy(tag = v.take(24)) } }, placeholder = "e.g. Just listed, Open house")
    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        (listOf("Just listed", "Open house", "For sale", "To let", "Viewing by appointment") + (if (t.oldPrice.isNotBlank()) listOf("New price") else emptyList()))
            .forEach { b -> SeloChip(b, t.tag == b) { set { copy(tag = if (tag == b) "" else b) } } }
    }
    SeloField("Open house date and time (optional)", t.event, { v -> set { copy(event = v.take(40)) } }, placeholder = "e.g. Sat 14 Dec · 10:00–13:00")
    SeloField("Payment line (optional)", t.finance, { v -> set { copy(finance = v.take(48)) } }, placeholder = "e.g. Deposit K24,000 · Min. 12 months")
    Text("Only add terms you really offer. Selo AI never estimates repayments for you.", color = Selo.Mute, fontSize = 11.sp)
    Text("Facts bar", fontWeight = FontWeight.Bold, fontSize = 14.sp)
    t.specs.forEachIndexed { i, sp ->
        val icon = sp.substringBefore('|', "check"); val txt = sp.substringAfter('|')
        Row(verticalAlignment = Alignment.CenterVertically) {
            SeloField(AdCatalogue.label(AdCatalogue.PROPERTY_ICONS, icon), txt, { v -> set { copy(specs = specs.toMutableList().also { it[i] = "$icon|${v.take(22)}" }) } }, Modifier.weight(1f))
            IconButton({ set { copy(specs = specs.filterIndexed { j, _ -> j != i }) } }) { Icon(Icons.Outlined.Close, "Remove", tint = Selo.Mute) }
        }
    }
    if (t.specs.size < 6) FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        AdCatalogue.PROPERTY_ICONS.filter { o -> t.specs.none { it.startsWith("${o.id}|") } }.forEach { o -> SeloChip("+ ${o.label}", false) { set { copy(specs = specs + "${o.id}|") } } }
    }
    SeloField("Highlights (one per line)", t.features.joinToString("\n"), { v -> set { copy(features = v.split('\n').map { it.take(34) }.take(6)) } }, singleLine = false)
    if (t.layout in setOf("land_sheet", "farm_board", "commercial_sheet")) {
        if (t.offer.startsWith("≈")) Text("Price per area: ${t.offer} — worked out from your listing's price and size.", color = Selo.Mute, fontSize = 11.sp)
        Text("Details table", fontWeight = FontWeight.Bold, fontSize = 14.sp)
        Text("Shown on the land, farm and commercial sheets. Filled from your listing; edit or remove anything.", color = Selo.Mute, fontSize = 11.sp)
        t.rows.forEachIndexed { i, row ->
            val label = row.substringBefore('|'); val value = row.substringAfter('|', "")
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                SeloField("Label", label, { v -> set { copy(rows = rows.toMutableList().also { it[i] = "${v.take(20).replace("|", "")}|$value" }) } }, Modifier.weight(0.9f))
                SeloField("Value", value, { v -> set { copy(rows = rows.toMutableList().also { it[i] = "$label|${v.take(28).replace("|", "")}" }) } }, Modifier.weight(1.1f))
                IconButton({ set { copy(rows = rows.filterIndexed { j, _ -> j != i }) } }) { Icon(Icons.Outlined.Close, "Remove", tint = Selo.Mute) }
            }
        }
        if (t.rows.size < 10) SeloChip("+ Add a row", false) { set { copy(rows = rows + "|") } }
    }
}

/** Car ad fields: badge, finance line, specification strip and highlights. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun CarTextFields(t: AdText, set: (AdText.() -> AdText) -> Unit) {
    SeloField("Badge (optional)", t.tag, { v -> set { copy(tag = v.take(26)) } }, placeholder = "e.g. Certified pre-owned, Demo vehicle")
    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        listOf("Just arrived", "Certified pre-owned", "Demo vehicle", "Low mileage", "One owner", "Now reduced").forEach { b -> SeloChip(b, t.tag == b) { set { copy(tag = if (tag == b) "" else b) } } }
    }
    SeloField("Finance line (optional)", t.finance, { v -> set { copy(finance = v.take(48)) } }, placeholder = "e.g. From K4,500/month · 20% deposit")
    Text("Only add finance terms you really offer. Leave it empty if you don't offer finance.", color = Selo.Mute, fontSize = 11.sp)
    Text("Specification strip", fontWeight = FontWeight.Bold, fontSize = 14.sp)
    t.specs.forEachIndexed { i, sp ->
        val icon = sp.substringBefore('|', "check"); val txt = sp.substringAfter('|')
        Row(verticalAlignment = Alignment.CenterVertically) {
            SeloField(AdCatalogue.label(AdCatalogue.SPEC_ICONS, icon), txt, { v -> set { copy(specs = specs.toMutableList().also { it[i] = "$icon|${v.take(22)}" }) } }, Modifier.weight(1f))
            IconButton({ set { copy(specs = specs.filterIndexed { j, _ -> j != i }) } }) { Icon(Icons.Outlined.Close, "Remove", tint = Selo.Mute) }
        }
    }
    if (t.specs.size < 6) FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        AdCatalogue.SPEC_ICONS.filter { o -> t.specs.none { it.startsWith("${o.id}|") } }.forEach { o -> SeloChip("+ ${o.label}", false) { set { copy(specs = specs + "${o.id}|") } } }
    }
    SeloField("Highlights (one per line)", t.features.joinToString("\n"), { v -> set { copy(features = v.split('\n').map { it.take(34) }.take(6)) } }, singleLine = false)
}

/* ---------------------------------------------------------------- result */

@Composable
private fun ResultView(r: AdExporter.Result, listingId: String, vehicleId: String?, propertyId: String?, d: AdDesign, onEdit: () -> Unit, onDone: () -> Unit) {
    val app = LocalAppState.current; val ctx = LocalContext.current; val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }; var msg by remember { mutableStateOf<String?>(null) }; var applied by remember { mutableStateOf(false) }
    Column(Modifier.fillMaxSize().background(Color.White).verticalScroll(rememberScrollState()).padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text("Your ad is ready", fontWeight = FontWeight.ExtraBold, fontSize = 20.sp)
        val player = remember(r.video) { ExoPlayer.Builder(ctx).build().apply { setMediaItem(MediaItem.fromUri(Uri.fromFile(r.video))); repeatMode = Player.REPEAT_MODE_ONE; prepare(); playWhenReady = true } }
        DisposableEffect(player) { onDispose { player.release() } }
        AndroidView({ PlayerView(it).apply { this.player = player; useController = false } }, Modifier.fillMaxWidth().aspectRatio(r.width / r.height.toFloat()).clip(RoundedCornerShape(12.dp)).background(Color.Black))
        msg?.let { Text(it, fontSize = 13.sp, color = if (applied) Selo.GreenDark else Selo.Red) }
        val what = when { vehicleId != null -> "car advert"; propertyId != null -> "property listing"; else -> "listing" }
        PrimaryButton(if (applied) "On your $what ✓" else "Use on my $what", color = Selo.Green, loading = busy, enabled = !busy && !applied) {
            busy = true; msg = null
            scope.launch {
                runCatching {
                    val paths = app.backend.uploadMedia(listOf(Uri.fromFile(r.video), Uri.fromFile(r.poster))) { }
                    if (propertyId != null) app.backend.property("re_listingPromo", mapOf("listingId" to propertyId, "videoPath" to paths[0], "posterPath" to paths[1], "design" to d.toJson().toString()))
                    else if (vehicleId != null) app.backend.auto("auto_vehiclePromo", mapOf("vehicleId" to vehicleId, "videoPath" to paths[0], "posterPath" to paths[1], "design" to d.toJson().toString()))
                    else app.backend.motion("motion_applyLocal", mapOf("listingId" to listingId, "videoPath" to paths[0], "posterPath" to paths[1], "design" to d.toJson().toString(), "apply" to true))
                }.onSuccess { applied = true; msg = "Buyers now see this ad on your listing. You can come back and edit it any time." }
                    .onFailure { msg = "Couldn't upload the ad. Check your connection and try again." }
                busy = false
            }
        }
        OutlineButton("Share on WhatsApp & more") {
            val uri = androidx.core.content.FileProvider.getUriForFile(ctx, "${ctx.packageName}.files", r.video)
            ctx.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("video/mp4").putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION), "Share your ad"))
        }
        if (applied && vehicleId == null && propertyId == null) OutlineButton("Promote it as a Feed Story") { app.navRequest.value = "promote/$listingId/story" }
        OutlineButton("Keep editing") { onEdit() }
        TextButton(onDone) { Text("Done", color = Selo.Mute) }
    }
}

/* ---------------------------------------------------------------- small UI pieces */

@Composable private fun Group(title: String, content: @Composable ColumnScope.() -> Unit) = Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
    Text(title, fontWeight = FontWeight.Bold, fontSize = 14.sp); content()
}

@OptIn(ExperimentalLayoutApi::class)
@Composable private fun Chips(items: List<Opt>, selected: String, onPick: (String) -> Unit) =
    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) { items.forEach { SeloChip(it.label, it.id == selected) { onPick(it.id) } } }

@Composable private fun Swatches(selected: String, onPick: (String) -> Unit) = Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
    AdCatalogue.COLOURS.forEach { h ->
        Box(Modifier.size(34.dp).background(Color(android.graphics.Color.parseColor(h)), CircleShape)
            .border(if (h.equals(selected, true)) 3.dp else 1.dp, if (h.equals(selected, true)) Selo.Red else Selo.Line, CircleShape).clickable { onPick(h) }.semantics { contentDescription = "Colour $h" })
    }
}

@Composable private fun ShotThumb(a: AdAssets, source: Int, number: Int?, selected: Boolean, onClick: () -> Unit) {
    val b = a.sources.getOrNull(source)?.photo ?: return
    Box(Modifier.size(64.dp).clip(RoundedCornerShape(10.dp)).border(if (selected) 3.dp else 0.dp, Selo.Red, RoundedCornerShape(10.dp)).clickable(onClick = onClick)) {
        Image(b.asImageBitmap(), null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
        number?.let { Text("$it", color = Color.White, fontWeight = FontWeight.Bold, fontSize = 12.sp, modifier = Modifier.align(Alignment.TopStart).background(Color(0x99000000), RoundedCornerShape(bottomEnd = 8.dp)).padding(horizontal = 6.dp)) }
    }
}

/* ---------------------------------------------------------------- media + cut-outs (on the phone) */

private const val MAX_SIDE = 1280

private fun loadUrl(url: String): Bitmap? = runCatching {
    // Time limits: a stalled connection must not leave the studio spinning for ever.
    val c = (java.net.URL(url).openConnection() as java.net.HttpURLConnection).apply { connectTimeout = 15_000; readTimeout = 30_000; instanceFollowRedirects = true }
    val bytes = try { c.inputStream.use { it.readBytes() } } finally { c.disconnect() }
    val o = BitmapFactory.Options().apply { inJustDecodeBounds = true }; BitmapFactory.decodeByteArray(bytes, 0, bytes.size, o)
    var s = 1; while (maxOf(o.outWidth, o.outHeight) / (s * 2) >= MAX_SIDE) s *= 2
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = s })
}.getOrNull()

private fun loadUri(ctx: Context, uri: Uri): Bitmap? = runCatching {
    if (Build.VERSION.SDK_INT >= 28) ImageDecoder.decodeBitmap(ImageDecoder.createSource(ctx.contentResolver, uri)) { dec, info, _ ->
        dec.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
        val s = maxOf(info.size.width, info.size.height); if (s > MAX_SIDE) dec.setTargetSize(info.size.width * MAX_SIDE / s, info.size.height * MAX_SIDE / s)
    } else ctx.contentResolver.openInputStream(uri)!!.use { BitmapFactory.decodeStream(it) }
}.getOrNull()

/** Product cut-outs with ML Kit on the phone. Quietly returns nulls (framed-card style) if the tool isn't available. */
private suspend fun cutouts(ctx: Context, photos: List<Bitmap>): List<Bitmap?> = runCatching {
    val seg = SubjectSegmentation.getClient(SubjectSegmenterOptions.Builder().enableForegroundBitmap().build())
    val mi = com.google.android.gms.common.moduleinstall.ModuleInstall.getClient(ctx)
    val have = runCatching { mi.areModulesAvailable(seg).await().areModulesAvailable() }.getOrDefault(true)
    if (!have) {
        runCatching { mi.installModules(com.google.android.gms.common.moduleinstall.ModuleInstallRequest.newBuilder().addApi(seg).build()).await() }
        withTimeoutOrNull(45_000) { while (!runCatching { mi.areModulesAvailable(seg).await().areModulesAvailable() }.getOrDefault(false)) delay(1_500); true } ?: return@runCatching photos.map { null }
    }
    photos.map { b -> runCatching { seg.process(InputImage.fromBitmap(b, 0)).await().foregroundBitmap }.getOrNull() }
}.getOrDefault(photos.map { null })

/** Designs saved on the phone per listing (with any extra photos the seller added), reopened for editing. */
object AdDraftStore {
    private fun prefs(ctx: Context) = ctx.getSharedPreferences("ad_studio", Context.MODE_PRIVATE)
    fun save(ctx: Context, listingId: String, d: AdDesign, extra: List<String>) {
        prefs(ctx).edit().putString("ad_$listingId", JSONObject().put("design", d.toJson()).put("extra", JSONArray(extra)).toString()).apply()
    }
    fun load(ctx: Context, listingId: String): Pair<AdDesign, List<String>>? = runCatching {
        val j = JSONObject(prefs(ctx).getString("ad_$listingId", null) ?: return null)
        val ex = j.optJSONArray("extra"); AdDesign.fromJson(j.getJSONObject("design")) to (0 until (ex?.length() ?: 0)).map { ex!!.getString(it) }
    }.getOrNull()
}
