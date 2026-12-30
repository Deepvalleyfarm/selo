package selo.Nachipa01.ui.screens.seller

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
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
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.PlayerView
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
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

@Composable
fun AdStudioScreen(listingId: String, onBack: () -> Unit) {
    val ctx = LocalContext.current.applicationContext
    val cutter = remember { StudioCutter(ctx) }
    AdStudioScreen(listingId, onBack, { loadStudioPhoto(ctx, it) }, { cutter.cut(it) })
}

/** How the listing's own details are doing; photos are tracked separately in [StudioPhotos]. */
private sealed interface Details { data object Loading : Details; data object Ready : Details; class Failed(val message: String) : Details }
private const val DETAILS_TIMEOUT_MS = 25_000L

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun AdStudioScreen(listingId: String, onBack: () -> Unit, loadPhoto: suspend (String) -> PhotoLoad, cutout: suspend (Bitmap) -> Bitmap?) {
    val app = LocalAppState.current
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var details by remember { mutableStateOf<Details>(Details.Loading) }
    var listing by remember { mutableStateOf<selo.Nachipa01.data.model.Listing?>(null) }
    var extraUris by remember { mutableStateOf<List<String>>(emptyList()) }
    var design by remember { mutableStateOf<AdDesign?>(null) }
    /** Selo AI's first design while the seller hasn't changed it: it may still be improved as photos and details arrive. */
    var untouched by remember { mutableStateOf<AdDesign?>(null) }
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
    var autoFamily by remember { mutableStateOf(SeloAiDirector.Family.GENERAL) }
    val photos = remember(listingId) { StudioPhotos(scope, loadPhoto, if (propertyId != null) null else cutout) }
    var photoUrls by remember { mutableStateOf<List<String>>(emptyList()) }
    val what = when { propertyId != null -> "property"; vehicleId != null -> "car"; else -> "product" }
    // Fashion templates the back office switched off (never all of them).
    var offTemplates by remember { mutableStateOf<Set<String>>(emptySet()) }
    LaunchedEffect(family) { if (family == SeloAiDirector.Family.FASHION.name) runCatching { app.backend.fashionSettings() }.onSuccess { offTemplates = it.disabledTemplates } }

    /** Shows the listing's photos and the seller's own, keeping every shot on its photo if the list changed. */
    fun showPhotos(urls: List<String>, own: List<String>) {
        val before = photos.slots.map { it.id }; val sameCount = photoUrls.size == urls.size
        photoUrls = urls; extraUris = own
        photos.show(urls, own)
        val auto = design === untouched
        design = design?.followPhotos(before, photos.slots.map { it.id }, sameCount)
        if (auto) untouched = design
    }
    /** A server call that may fail or time out: null means "try again", never an endless wait. */
    suspend fun <T : Any> ask(call: suspend () -> T?): T? = withTimeoutOrNull(DETAILS_TIMEOUT_MS) {
        try { call() } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Throwable) { null }
    }

    // 1. The design saved on this phone opens straight away, with its photos from the phone's cache.
    // 2. The listing's details are read; its photos load side by side (StudioPhotos) and the studio opens with the first one.
    var loadTry by remember { mutableIntStateOf(0) }
    LaunchedEffect(listingId, loadTry) {
        details = Details.Loading
        var saved: AdDraft? = null
        if (loadTry == 0) {
            saved = withContext(Dispatchers.IO) { AdDraftStore.load(ctx, listingId) }
            saved?.let { s ->
                extraUris = s.extra
                if (propertyId == null || s.design.text.isProperty) { design = s.design; restored = true }
                s.photos?.let { showPhotos(it, s.extra) }
            }
        }
        @Suppress("UNCHECKED_CAST")
        fun urlsIn(m: Map<String, Any?>, key: String) = ((m["media"] as? Map<String, Any?>)?.get(key) as? List<Map<String, Any?>>).orEmpty()
            // A photo the server lists without an address still counts as a photo that couldn't be opened.
            .mapIndexed { i, p -> (p["url"] as? String)?.takeIf { it.isNotBlank() } ?: "$NO_ADDRESS$i" }
        if (propertyId != null) {
            @Suppress("UNCHECKED_CAST") val pm = ask { app.backend.property("re_listing", mapOf("id" to propertyId)) as Map<String, Any?> }.orEmpty()
            if (pm.isEmpty()) { details = Details.Failed("Couldn't open this property. Check your connection and try again."); return@LaunchedEffect }
            if (pm["owner"] != true) { design = null; showPhotos(emptyList(), emptyList()); details = Details.Failed("Only the seller of this property can make an ad for it."); return@LaunchedEffect }
            property = PropertyAdDirector.fromListing(pm, ::adMoney)
            showPhotos(urlsIn(pm, "photos").take(5), extraUris)
        } else if (vehicleId != null) {
            @Suppress("UNCHECKED_CAST") val vm = ask { app.backend.auto("auto_vehicle", mapOf("id" to vehicleId)) as Map<String, Any?> }.orEmpty()
            if (vm.isEmpty()) { details = Details.Failed("Couldn't open this car. Check your connection and try again."); return@LaunchedEffect }
            car = CarAdDirector.fromVehicle(vm, ::adMoney)
            showPhotos(urlsIn(vm, "originals").take(5), extraUris)
        } else {
            // Extras that only refine the first design never hold up the studio.
            if (loadTry == 0) launch {
                val profile = ask { app.backend.auto("seller_profiles")["active"] as? String } ?: return@launch
                androidx.compose.runtime.snapshotFlow { listing }.first { it != null }.let { l ->
                    val f = SeloAiDirector.familyOf(l?.category ?: "", l?.title ?: "", profile)
                    if (family == autoFamily.name) family = f.name
                    autoFamily = f
                }
            }
            if (loadTry == 0 && saved == null) launch {
                val j = ask { app.backend.motion("motion_localDesign", mapOf("listingId" to listingId))["design"] as? String } ?: return@launch
                val theirs = runCatching { AdDesign.fromJson(JSONObject(j)) }.getOrNull() ?: return@launch
                if (design === untouched && extraUris.isEmpty()) { design = theirs; untouched = null; restored = true }
            }
            val l = ask { app.backend.listing(listingId) }
            if (l == null) { details = Details.Failed("Couldn't open this listing. Check your connection and try again."); return@LaunchedEffect }
            listing = l
            val f = SeloAiDirector.familyOf(l.category, l.title, null)
            autoFamily = f; if (family == null) family = f.name
            showPhotos(l.photoUrls.ifEmpty { listOfNotNull(l.thumbUrl) }.filter { it.isNotBlank() }.take(6), extraUris)
        }
        details = Details.Ready
    }

    // Selo AI's first design, from the photos that are loaded or on their way. Redone if a photo fails, until the seller edits it.
    val usable = photos.slots.indices.filter { !photos.slots[it].failed }
    LaunchedEffect(details, usable, autoFamily, design == null) {
        if (details !is Details.Ready || usable.isEmpty() || !(design == null || design === untouched)) return@LaunchedEffect
        val fresh = runCatching {
            property?.let { PropertyAdDirector.design(it, usable.size) } ?: car?.let { CarAdDirector.design(it, usable.size) }
                ?: listing.directed(usable.size, app.session.value?.storeName ?: listing?.sellerName ?: "", autoFamily)
        }.getOrNull()
        if (fresh == null) { details = Details.Failed("Couldn't prepare the ad for this $what. Please try again."); return@LaunchedEffect }
        untouched = fresh.copy(shots = fresh.shots.map { it.copy(source = usable[it.source]) }); design = untouched
    }
    // Auto-save every change (debounced): designs can be reopened and edited later. Selo AI's own first design isn't saved
    // until it is edited, so it can't replace a design stored with the listing that is still on its way.
    LaunchedEffect(design, extraUris, photoUrls) {
        val d = design ?: return@LaunchedEffect
        if (d === untouched && extraUris.isEmpty()) return@LaunchedEffect
        delay(700); AdDraftStore.save(ctx, listingId, d, extraUris, photoUrls)
    }
    val a = photos.assets
    /** What plays and is exported: the shots whose photos have arrived. */
    val live = remember(design, photos.slots) { design?.playable(photos.slots) }
    // Real-time preview clock.
    LaunchedEffect(playing, live?.totalSeconds, a != null) {
        val total = live?.totalSeconds ?: return@LaunchedEffect
        if (!playing || a == null) return@LaunchedEffect
        var last = 0L
        while (true) { withFrameNanos { now -> if (last != 0L) time = (time + (now - last) / 1e9f) % total; last = now } }
    }

    val pick = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(4)) { uris ->
        uris.forEach { runCatching { ctx.contentResolver.takePersistableUriPermission(it, Intent.FLAG_GRANT_READ_URI_PERMISSION) } }
        val added = uris.map { it.toString() }.distinct() - extraUris.toSet()
        if (added.isEmpty()) return@rememberLauncherForActivityResult
        // None of the listing's photos opened: the first design is made from the added ones.
        if (design === untouched && photos.slots.all { it.failed }) { design = null; untouched = null }
        showPhotos(photoUrls, extraUris + added)
        design = design?.let { d -> d.copy(shots = d.shots + added.mapIndexed { i, id -> AdShot(photos.slots.indexOfFirst { it.id == id }, AdCatalogue.CAMERA[(d.shots.size + i) % 6].id, seconds = 3.5f) }) }
    }
    val addPhotos = { pick.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }
    // The listing is read again too: its photo addresses may have been corrected since.
    val tryAgain: () -> Unit = { photos.retryFailed(); loadTry++ }

    fun update(jump: Float? = null, f: AdDesign.() -> AdDesign) { design = design?.f(); if (jump != null) time = jump.coerceIn(0f, ((design?.playable(photos.slots)?.totalSeconds ?: 1f) - 0.05f).coerceAtLeast(0f)) }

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
        val d = design
        if (result != null && d != null) { ResultView(result!!, listingId, vehicleId, propertyId, d, onEdit = { result = null; playing = true }, onDone = onBack); return@Column }
        if (d == null || a == null || live == null) {
            val slots = photos.slots; val problem = details as? Details.Failed
            StudioFrame {
                when {
                    problem != null && (d == null || slots.isEmpty()) -> StudioMessage(problem.message, "Try again" to tryAgain)
                    photos.pending > 0 -> StudioProgress(if (slots.size == 1) "Loading your photo…" else "Loading your ${slots.size} photos…")
                    details is Details.Loading -> StudioProgress("Selo AI is preparing your studio…")
                    slots.isEmpty() -> StudioMessage(if (propertyId != null) "Add photos of your property to start." else "Add a photo of your $what to start.", "Add photos" to addPhotos)
                    slots.all { it.failed } -> StudioMessage(faultMessage(slots, slots.size, what), "Try again" to tryAgain, "Add photos" to addPhotos)
                    else -> StudioProgress("Selo AI is designing your ad…")   // one frame: the design is made as soon as a photo is ready
                }
            }
            return@Column
        }
        // ---------------- live preview
        Box(Modifier.fillMaxWidth().weight(0.46f).padding(top = 8.dp), contentAlignment = Alignment.Center) {
            AdPreview(live, a, time.coerceAtMost(live.totalSeconds - 0.05f), Modifier.fillMaxHeight().clip(RoundedCornerShape(14.dp)).clickable { playing = !playing })
            if (!playing) Icon(Icons.Outlined.PlayCircle, "Play", tint = Color.White, modifier = Modifier.size(56.dp))
        }
        Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            IconButton({ playing = !playing }) { Icon(if (playing) Icons.Outlined.PauseCircle else Icons.Outlined.PlayCircle, if (playing) "Pause" else "Play", tint = Color.White) }
            Slider(time, { time = it; playing = false }, valueRange = 0f..live.totalSeconds, modifier = Modifier.weight(1f),
                colors = SliderDefaults.colors(thumbColor = Selo.Red, activeTrackColor = Selo.Red))
            Text("%.1fs".format(live.totalSeconds), color = Color.White, fontSize = 12.sp)
        }
        // What is still happening, or went wrong, never closes the studio.
        val failed = photos.failed
        when {
            photos.pending > 0 -> StudioLine("Loading ${photos.pending} more photo${if (photos.pending == 1) "" else "s"}… you can start editing.")
            failed.isNotEmpty() -> StudioLine(faultMessage(failed, photos.slots.size, what) + " The video uses the photos that opened.", "Try again" to tryAgain, "Add photos" to addPhotos)
            details is Details.Failed -> StudioLine((details as Details.Failed).message, "Try again" to tryAgain)
            photos.cutting > 0 -> StudioLine("Selo AI is cutting out your product… you can keep editing.")
        }
        if (restored) Text("Your saved design — keep editing or pick a Selo AI style.", color = Color(0xFFB4B4C0), fontSize = 11.sp, modifier = Modifier.padding(horizontal = 16.dp))
        // ---------------- controls
        val tabs = listOf("Selo AI", "Background", "Motion", "Effects", "Text", "Look & format")
        ScrollableTabRow(tab, edgePadding = 8.dp, containerColor = Color(0xFF16161D), contentColor = Color.White) {
            tabs.forEachIndexed { i, t -> Tab(tab == i, { tab = i }, text = { Text(t, fontSize = 13.sp, fontWeight = if (tab == i) FontWeight.Bold else FontWeight.Normal) }) }
        }
        Column(Modifier.weight(0.54f).fillMaxWidth().background(Color.White).verticalScroll(rememberScrollState()).padding(14.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            when (tab) {
                0 -> if (propertyId != null && property == null || vehicleId != null && car == null) Text("Templates appear here once your $what's details have loaded.", color = Selo.Mute, fontSize = 12.sp)
                    else if (property != null) PropertyStylesTab(live, a, property!!) { ps -> update(0.2f) { PropertyAdDirector.restyle(this, ps, property!!) }; restored = false }
                    else if (car != null) CarStylesTab(live, a, car!!) { cs -> update(0.2f) { CarAdDirector.restyle(this, cs, car!!) }; restored = false }
                    else StylesTab(live, a, listing, SeloAiDirector.Family.valueOf(family ?: "GENERAL"), { family = it.name }, offTemplates) { s -> update(0.2f) { SeloAiDirector.restyle(this, s) }; restored = false }
                1 -> if (property != null || d.text.isProperty) {
                    Text("Property photos are shown whole and full-frame, exactly as you took them — never cut out or placed on a drawn scene. Each photo is one shot; the ad pans gently across it.",
                        color = Selo.Mute, fontSize = 12.sp)
                    OutlineButton("Add more photos") { addPhotos() }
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
                    OutlineButton("Add more photos") { addPhotos() }
                }
                2 -> {
                    Group("Shots") {
                        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            d.shots.forEachIndexed { i, s -> ShotThumb(photos.slots.getOrNull(s.source), i + 1, i == shotSel) { shotSel = i; update(d.startOf(i, photos.slots) + 0.3f) { this } } }
                            if (d.shots.size < 6) Box(Modifier.size(64.dp).border(1.dp, Selo.Line, RoundedCornerShape(10.dp)).clickable {
                                update { copy(shots = shots + AdShot(usable[shots.size % usable.size], AdCatalogue.CAMERA[shots.size % 6].id, seconds = 3.5f)) } }, contentAlignment = Alignment.Center) { Icon(Icons.Outlined.Add, "Add shot") }
                        }
                    }
                    val sel = shotSel.coerceIn(0, d.shots.lastIndex); val s = d.shots[sel]
                    Group("Camera move — shot ${sel + 1}") { Chips(AdCatalogue.CAMERA, s.camera) { id -> update(d.startOf(sel, photos.slots) + 0.1f) { copy(shots = shots.mapIndexed { i, x -> if (i == sel) x.copy(camera = id) else x }) } } }
                    Group("Photo for this shot") { Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        photos.slots.forEachIndexed { si, slot -> ShotThumb(slot, null, si == s.source) { update { copy(shots = shots.mapIndexed { i, x -> if (i == sel) x.copy(source = si) else x }) } } } } }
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
            // A template can say "Buy one get one free": buyers would expect it, so it must be true.
            listing?.let { l ->
                val cut = l.offerPriceNgwee < l.priceNgwee
                val claims = remember(d.text, l) { AdTruth.unbacked(d.text, "${l.title} ${l.description}", cut) }
                if (claims.isNotEmpty()) {
                    NoteBox("Your ad says ${claims.joinToString(" and ") { "“$it”" }}, but your listing doesn't. Keep it only if buyers will really get it.", Tone.WARN)
                    OutlineButton("Use my listing's own words") { update(0.2f) { val own = l.directed(1, text.brand, autoFamily).text
                        copy(text = text.copy(headline = SeloAiDirector.headline(l.title, l.category), description = SeloAiDirector.shortDescription(l.description, l.title), details = l.locationLabel.take(60), tag = "", price = own.price, oldPrice = own.oldPrice, offer = own.offer)) } }
                }
            }
            exportProgress?.let { p ->
                Text("Selo AI is making your video… ${(p * 100).toInt()}%", fontWeight = FontWeight.SemiBold); LinearProgressIndicator({ p }, Modifier.fillMaxWidth(), color = Selo.Red)
            } ?: PrimaryButton("Create video (%.0f s)".format(live.totalSeconds), enabled = photos.pending == 0, whyDisabled = "Your photos are still loading.") {
                playing = false; exportProgress = 0f; note = null
                scope.launch {
                    runCatching { AdExporter.export(live, a, File(ctx.cacheDir, "ads")) { p -> exportProgress = p } }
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
    val d = SeloAiDirector.design(l?.category ?: "", l?.title ?: "", l?.description ?: "", priceK, l?.discountPct ?: 0.0, brand, sources, l?.locationLabel ?: "", family = family)
    // The "was" price is the listing's real one, not worked back from a percentage; a fixed amount off shows it too.
    return if (l != null && l.offerPriceNgwee < l.priceNgwee) d.copy(text = d.text.copy(oldPrice = Fees.formatK(l.priceNgwee).replace(" ", ""))) else d.copy(text = d.text.copy(oldPrice = "", offer = ""))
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
            val thumb = rememberThumb(ps.style.id, d.text.price, d.text.finance, d.text.event, d.shots.firstOrNull()?.source, a) { styleThumb(PropertyAdDirector.restyle(d, ps, p).copy(aspect = "4:5"), a) }
            Column(Modifier.width(120.dp).clickable { onPick(ps) }, horizontalAlignment = Alignment.CenterHorizontally) {
                Thumb(thumb, ps.style.label, Modifier.size(120.dp, 150.dp).clip(RoundedCornerShape(10.dp)).border(if (d.name == ps.style.label) 3.dp else 0.dp, Selo.Red, RoundedCornerShape(10.dp)))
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
            val thumb = rememberThumb(cs.style.id, d.text.price, d.text.finance, d.shots.firstOrNull()?.source, a) { styleThumb(CarAdDirector.restyle(d, cs, car).copy(aspect = "4:5"), a) }
            Column(Modifier.width(120.dp).clickable { onPick(cs) }, horizontalAlignment = Alignment.CenterHorizontally) {
                Thumb(thumb, cs.style.label, Modifier.size(120.dp, 150.dp).clip(RoundedCornerShape(10.dp)).border(if (d.name == cs.style.label) 3.dp else 0.dp, Selo.Red, RoundedCornerShape(10.dp)))
                Text(cs.style.label, fontSize = 11.sp, fontWeight = FontWeight.SemiBold, maxLines = 2)
            }
        }
    }
}

@Composable
private fun StyleRow(styles: List<SeloAiDirector.Style>, d: AdDesign, a: AdAssets, onPick: (SeloAiDirector.Style) -> Unit) {
    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        styles.forEach { s ->
            val thumb = rememberThumb(s.id, d.text, d.shots.firstOrNull()?.source, a) { styleThumb(SeloAiDirector.restyle(d, s).copy(aspect = "9:16"), a) }
            Column(Modifier.width(96.dp).clickable { onPick(s) }, horizontalAlignment = Alignment.CenterHorizontally) {
                Thumb(thumb, s.label, Modifier.size(96.dp, 170.dp).clip(RoundedCornerShape(10.dp)).border(if (d.name == s.label) 3.dp else 0.dp, Selo.Red, RoundedCornerShape(10.dp)))
                Text(s.label, fontSize = 11.sp, fontWeight = FontWeight.SemiBold, maxLines = 2)
            }
        }
    }
}

private val thumbWork = Dispatchers.Default.limitedParallelism(2)

/** Template pictures are drawn off the main thread: a page has dozens, and drawing them in place froze the studio while it opened. */
@Composable
private fun rememberThumb(vararg keys: Any?, draw: () -> Bitmap): Bitmap? {
    var thumb by remember { mutableStateOf<Bitmap?>(null) }
    LaunchedEffect(*keys) { withContext(thumbWork) { runCatching(draw).getOrNull() }?.let { thumb = it } }
    return thumb
}

@Composable
private fun Thumb(b: Bitmap?, label: String, modifier: Modifier) =
    if (b != null) Image(b.asImageBitmap(), label, modifier, contentScale = ContentScale.Crop) else Box(modifier.background(Selo.Line))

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
                    .onFailure { msg = (it as? selo.Nachipa01.data.repo.BackendException)?.message?.takeIf { m -> m.isNotBlank() } ?: "Couldn't add the ad to your $what. Check your connection and try again." }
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

@Composable private fun ShotThumb(slot: StudioSlot?, number: Int?, selected: Boolean, onClick: () -> Unit) {
    Box(Modifier.size(64.dp).clip(RoundedCornerShape(10.dp)).border(if (selected) 3.dp else 0.dp, Selo.Red, RoundedCornerShape(10.dp)).background(Selo.Line).clickable(onClick = onClick), contentAlignment = Alignment.Center) {
        val b = slot?.source?.photo
        if (b != null) Image(b.asImageBitmap(), null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
        else if (slot?.pending == true) CircularProgressIndicator(Modifier.size(20.dp), color = Selo.Red, strokeWidth = 2.dp)
        else Icon(Icons.Outlined.BrokenImage, "Photo didn't open", tint = Selo.Mute)
        number?.let { Text("$it", color = Color.White, fontWeight = FontWeight.Bold, fontSize = 12.sp, modifier = Modifier.align(Alignment.TopStart).background(Color(0x99000000), RoundedCornerShape(bottomEnd = 8.dp)).padding(horizontal = 6.dp)) }
    }
}

/** The studio's layout before there is something to preview, so the screen is there from the first moment. */
@Composable private fun ColumnScope.StudioFrame(content: @Composable ColumnScope.() -> Unit) {
    Box(Modifier.fillMaxWidth().weight(0.62f).padding(16.dp).background(Color(0xFF1B1B23), RoundedCornerShape(14.dp)), contentAlignment = Alignment.Center) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp), content = content)
    }
    Row(Modifier.fillMaxWidth().background(Color(0xFF16161D)).padding(horizontal = 16.dp, vertical = 14.dp), horizontalArrangement = Arrangement.spacedBy(20.dp)) {
        listOf("Selo AI", "Background", "Motion", "Effects").forEach { Text(it, color = Color(0xFF6E6E7A), fontSize = 13.sp, maxLines = 1) }
    }
    Row(Modifier.fillMaxWidth().weight(0.38f).background(Color.White).padding(14.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        repeat(3) { Box(Modifier.weight(1f).height(130.dp).background(Selo.Line, RoundedCornerShape(10.dp))) }
    }
}
@Composable private fun StudioProgress(text: String) { CircularProgressIndicator(color = Selo.Red); Text(text, color = Color.White, fontSize = 13.sp, textAlign = TextAlign.Center) }
@Composable private fun StudioMessage(text: String, vararg actions: Pair<String, () -> Unit>) {
    Text(text, color = Color.White, fontSize = 14.sp, textAlign = TextAlign.Center)
    actions.forEachIndexed { i, (label, go) -> if (i == 0) PrimaryButton(label) { go() } else TextButton(go) { Text(label, color = Color.White, fontWeight = FontWeight.Bold) } }
}
@OptIn(ExperimentalLayoutApi::class)
@Composable private fun StudioLine(text: String, vararg actions: Pair<String, () -> Unit>) = Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 2.dp)) {
    Text(text, color = Color(0xFFFFE2A8), fontSize = 11.sp)
    if (actions.isNotEmpty()) FlowRow { actions.forEach { (label, go) -> TextButton(go, contentPadding = PaddingValues(end = 16.dp)) { Text(label, color = Color.White, fontWeight = FontWeight.Bold, fontSize = 12.sp) } } }
}

/** Designs saved on the phone per listing (with any extra photos the seller added), reopened for editing. */
class AdDraft(val design: AdDesign, val extra: List<String>, /** The listing's photos the design was made with (null in older drafts). */ val photos: List<String>?)

object AdDraftStore {
    private fun prefs(ctx: Context) = ctx.getSharedPreferences("ad_studio", Context.MODE_PRIVATE)
    fun save(ctx: Context, listingId: String, d: AdDesign, extra: List<String>, photos: List<String>) {
        prefs(ctx).edit().putString("ad_$listingId", JSONObject().put("design", d.toJson()).put("extra", JSONArray(extra)).put("photos", JSONArray(photos)).toString()).apply()
    }
    fun load(ctx: Context, listingId: String): AdDraft? = runCatching {
        val j = JSONObject(prefs(ctx).getString("ad_$listingId", null) ?: return null)
        fun list(k: String) = j.optJSONArray(k)?.let { a -> List(a.length()) { a.getString(it) } }
        AdDraft(AdDesign.fromJson(j.getJSONObject("design")), list("extra").orEmpty(), list("photos"))
    }.getOrNull()
}
