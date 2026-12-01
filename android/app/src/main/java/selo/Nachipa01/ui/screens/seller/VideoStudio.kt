package selo.Nachipa01.ui.screens.seller

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioManager
import android.media.MediaMetadataRetriever
import android.media.ToneGenerator
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.OptIn
import androidx.camera.core.CameraSelector
import androidx.camera.video.FileOutputOptions
import androidx.camera.video.Recording
import androidx.camera.video.VideoRecordEvent
import androidx.camera.view.CameraController
import androidx.camera.view.LifecycleCameraController
import androidx.camera.view.PreviewView
import androidx.camera.view.video.AudioConfig
import androidx.compose.foundation.Canvas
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
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import androidx.media3.common.audio.SpeedProvider
import androidx.media3.common.util.UnstableApi
import androidx.media3.effect.Presentation
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.transformer.Composition
import androidx.media3.transformer.EditedMediaItem
import androidx.media3.transformer.EditedMediaItemSequence
import androidx.media3.transformer.Effects
import androidx.media3.transformer.ExportException
import androidx.media3.transformer.ExportResult
import androidx.media3.transformer.ProgressHolder
import androidx.media3.transformer.Transformer
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.PlayerView
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import selo.Nachipa01.domain.StudioEffects
import selo.Nachipa01.domain.VideoEdit
import selo.Nachipa01.domain.VideoEdit.Clip
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.components.*
import selo.Nachipa01.ui.theme.Selo
import java.io.File
import java.util.UUID
import kotlin.coroutines.resume

/* ============================================================ 2a. video recorder */

private fun studioPrefs(ctx: Context) = ctx.getSharedPreferences("listing_studio", Context.MODE_PRIVATE)

/**
 * Portrait recorder. Flip between cameras (also while recording: the current piece ends and the next one
 * starts on the other camera), a countdown before recording starts, and an optional auto-stop.
 * Every piece becomes a clip in the editor.
 */
@SuppressLint("MissingPermission")
@Composable
fun CameraScreen(onBack: () -> Unit, onDone: () -> Unit) {
    val ctx = LocalContext.current
    val owner = LocalLifecycleOwner.current
    val app = LocalAppState.current
    val cfg by app.config.collectAsState()
    val user = app.session.value?.msisdn ?: "guest"
    var granted by remember { mutableStateOf(listOf(Manifest.permission.CAMERA, Manifest.permission.RECORD_AUDIO).all {
        ContextCompat.checkSelfPermission(ctx, it) == PackageManager.PERMISSION_GRANTED }) }
    val perm = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { granted = it[Manifest.permission.CAMERA] == true }
    LaunchedEffect(Unit) { if (!granted) perm.launch(arrayOf(Manifest.permission.CAMERA, Manifest.permission.RECORD_AUDIO)) }

    val clips = app.videoClips
    var front by remember { mutableStateOf(false) }
    var recording by remember { mutableStateOf<Recording?>(null) }
    var pieceMs by remember { mutableLongStateOf(0L) }
    var flipAfterStop by remember { mutableStateOf(false) }
    var countdown by remember { mutableIntStateOf(VideoEdit.countdownOrDefault(studioPrefs(ctx).getInt("countdown_$user", 0))) }
    var autoStop by remember { mutableIntStateOf(VideoEdit.autoStopOrDefault(studioPrefs(ctx).getInt("autostop_$user", 0))) }
    var counting by remember { mutableIntStateOf(0) }
    var error by remember { mutableStateOf<String?>(null) }
    val wave = remember { mutableStateListOf<Float>() }
    val controller = remember { LifecycleCameraController(ctx).apply { cameraSelector = CameraSelector.DEFAULT_BACK_CAMERA } }
    val hasFront = remember { mutableStateOf(true) }
    LaunchedEffect(granted) { if (granted) { controller.setEnabledUseCases(CameraController.VIDEO_CAPTURE); controller.bindToLifecycle(owner)
        hasFront.value = runCatching { controller.hasCamera(CameraSelector.DEFAULT_FRONT_CAMERA) }.getOrDefault(true) } }
    val tone = remember { runCatching { ToneGenerator(AudioManager.STREAM_MUSIC, 80) }.getOrNull() }
    DisposableEffect(Unit) { onDispose { tone?.release() } }

    val recordedMs = VideoEdit.totalMs(clips)
    val limitMs = VideoEdit.stopAfterMs(autoStop, cfg.videoMaxSec, 0)
    val full = recordedMs >= limitMs || !VideoEdit.canAdd(clips)

    fun startPiece() {
        wave.clear(); error = null
        val f = File(selo.Nachipa01.data.repo.MediaPrep.mediaDir(ctx), "rec-${UUID.randomUUID()}.mp4")
        val wasFront = front
        recording = controller.startRecording(FileOutputOptions.Builder(f).build(), AudioConfig.create(true), ContextCompat.getMainExecutor(ctx)) { e ->
            when (e) {
                is VideoRecordEvent.Status -> { val amp = e.recordingStats.audioStats.audioAmplitude.toFloat(); wave.add(amp.coerceIn(0f, 1f)); if (wave.size > 60) wave.removeAt(0) }
                is VideoRecordEvent.Finalize -> {
                    val ms = e.recordingStats.recordedDurationNanos / 1_000_000
                    if ((!e.hasError() || e.error == VideoRecordEvent.Finalize.ERROR_DURATION_LIMIT_REACHED) && ms > 0)
                        clips.add(Clip(Uri.fromFile(f).toString(), ms, front = wasFront))
                    else if (e.hasError()) error = "Recording failed. Try again."
                    if (flipAfterStop) {
                        flipAfterStop = false; front = !front
                        controller.cameraSelector = if (front) CameraSelector.DEFAULT_FRONT_CAMERA else CameraSelector.DEFAULT_BACK_CAMERA
                        if (VideoEdit.canAdd(clips) && VideoEdit.totalMs(clips) < limitMs) startPiece()
                    }
                }
            }
        }
    }
    fun stopPiece() { recording?.stop(); recording = null }
    // Recording clock + auto-stop at the earlier of the chosen limit and the platform maximum.
    LaunchedEffect(recording) {
        pieceMs = 0
        while (recording != null) { delay(100); pieceMs += 100
            if (pieceMs >= VideoEdit.stopAfterMs(autoStop, cfg.videoMaxSec, VideoEdit.totalMs(clips))) stopPiece() }
    }
    // Countdown: beeps on 3, 2, 1, then records; tapping again cancels.
    LaunchedEffect(counting > 0) {
        while (counting > 0) {
            if (VideoEdit.beepAt(counting)) tone?.startTone(ToneGenerator.TONE_PROP_BEEP, 120)
            delay(1000)
            if (counting == 0) break // cancelled
            counting--
            if (counting == 0) startPiece()
        }
    }
    fun toggle() {
        when {
            recording != null -> stopPiece()
            counting > 0 -> counting = 0
            full -> {}
            countdown > 0 -> counting = countdown
            else -> startPiece()
        }
    }
    fun flip() {
        if (recording != null) { flipAfterStop = true; stopPiece(); return }
        front = !front
        controller.cameraSelector = if (front) CameraSelector.DEFAULT_FRONT_CAMERA else CameraSelector.DEFAULT_BACK_CAMERA
    }

    val shownMs = recordedMs + (if (recording != null) pieceMs else 0)
    val left = ((limitMs - shownMs) / 1000).coerceAtLeast(0)
    Box(Modifier.fillMaxSize().background(Color.Black)) {
        // PreviewView mirrors the front camera on screen only; the saved video is not mirrored.
        if (granted) AndroidView({ PreviewView(it).apply { this.controller = controller; scaleType = PreviewView.ScaleType.FILL_CENTER } }, Modifier.fillMaxSize())
        else Text("Camera and microphone permission are needed to record your advert.", color = Color.White, modifier = Modifier.align(Alignment.Center).padding(24.dp))
        Box(Modifier.align(Alignment.Center).fillMaxWidth(.78f).fillMaxHeight(.5f).border(2.dp, Color.White.copy(.5f), RoundedCornerShape(16.dp)))
        if (counting > 0) Text("$counting", color = Color.White, fontSize = 96.sp, fontWeight = FontWeight.Black, modifier = Modifier.align(Alignment.Center))
        Column(Modifier.fillMaxWidth().statusBarsPadding().padding(12.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                IconButton({ stopPiece(); counting = 0; onBack() }) { Icon(Icons.Outlined.Close, "Close", tint = Color.White) }
                Spacer(Modifier.weight(1f))
                Text(if (recording != null) "● ${left}s left" else "${VideoEdit.fmt(shownMs)} / ${limitMs / 1000}s", color = Color.White, fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Bold,
                    modifier = Modifier.background(if (recording != null) Selo.Red else Color.Black.copy(.45f), RoundedCornerShape(9.dp)).padding(horizontal = 10.dp, vertical = 4.dp))
                Spacer(Modifier.weight(1f))
                if (hasFront.value) IconButton(::flip) { Icon(Icons.Outlined.Cameraswitch, if (front) "Use back camera" else "Use front camera", tint = Color.White) }
                else Spacer(Modifier.width(48.dp))
            }
            Canvas(Modifier.padding(top = 10.dp).fillMaxWidth(.8f).height(36.dp)) {
                val n = 60; val w = size.width / n
                wave.forEachIndexed { i, a -> val h = (4f + a * size.height * 3).coerceAtMost(size.height)
                    drawRoundRect(Color.White, Offset(i * w, (size.height - h) / 2), androidx.compose.ui.geometry.Size(w * .6f, h), androidx.compose.ui.geometry.CornerRadius(3f)) }
            }
            if (recording == null && counting == 0) {
                OptionRow("Timer", VideoEdit.COUNTDOWNS, countdown, { if (it == 0) "Off" else "${it}s" }) {
                    countdown = it; studioPrefs(ctx).edit().putInt("countdown_$user", it).apply() }
                OptionRow("Stop at", VideoEdit.AUTO_STOPS.filter { it <= cfg.videoMaxSec }, autoStop, { if (it == 0) "Max" else "${it}s" }) {
                    autoStop = it; studioPrefs(ctx).edit().putInt("autostop_$user", it).apply() }
            }
            error?.let { Text(it, color = Color.White, modifier = Modifier.padding(top = 6.dp).background(Selo.Red, RoundedCornerShape(8.dp)).padding(6.dp)) }
        }
        Column(Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(bottom = 24.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            if (clips.isNotEmpty()) Text("${clips.size} clip${if (clips.size == 1) "" else "s"} · ${VideoEdit.fmt(recordedMs)}", color = Color.White, fontSize = 12.sp, modifier = Modifier.padding(bottom = 6.dp))
            LinearProgressIndicator({ (shownMs / limitMs.coerceAtLeast(1).toFloat()).coerceIn(0f, 1f) }, Modifier.fillMaxWidth(.8f).height(4.dp), color = Selo.Red, trackColor = Color.White.copy(.3f))
            Spacer(Modifier.height(18.dp))
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(56.dp))
                Spacer(Modifier.width(28.dp))
                Box(Modifier.size(78.dp).border(4.dp, Color.White, CircleShape).clickable(enabled = granted) { toggle() }, contentAlignment = Alignment.Center) {
                    Box(Modifier.size(if (recording != null) 28.dp else 58.dp).background(if (full && recording == null) Color.Gray else Color(0xFFFF3B4F), if (recording != null) RoundedCornerShape(6.dp) else CircleShape))
                }
                Spacer(Modifier.width(28.dp))
                Box(Modifier.size(56.dp), contentAlignment = Alignment.Center) {
                    if (clips.isNotEmpty() && recording == null && counting == 0) IconButton({ onDone() }, Modifier.size(56.dp).background(Color.White, CircleShape)) {
                        Icon(Icons.Outlined.ArrowForward, "Edit clips", tint = Selo.Red) }
                }
            }
            Text(when { counting > 0 -> "Tap to cancel"; recording != null -> "Tap to stop"; full -> "Limit reached — tap → to edit"; clips.isEmpty() -> "Tap to record"; else -> "Tap to add another clip" },
                color = Color.White, fontSize = 12.sp, modifier = Modifier.padding(top = 6.dp))
        }
    }
}

@Composable
private fun OptionRow(label: String, options: List<Int>, value: Int, text: (Int) -> String, onPick: (Int) -> Unit) {
    Row(Modifier.padding(top = 8.dp).horizontalScroll(rememberScrollState()), verticalAlignment = Alignment.CenterVertically) {
        Text(label, color = Color.White, fontSize = 12.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(end = 6.dp))
        options.forEach { o ->
            val on = o == value
            Text(text(o), color = if (on) Color.Black else Color.White, fontSize = 12.sp, fontWeight = FontWeight.Bold,
                modifier = Modifier.padding(horizontal = 3.dp).clip(RoundedCornerShape(12.dp)).background(if (on) Color.White else Color.Black.copy(.45f))
                    .clickable { onPick(o) }.padding(horizontal = 10.dp, vertical = 5.dp))
        }
    }
}

/* ============================================================ 2a+. clip editor */

private fun durationMs(ctx: Context, uri: Uri): Long = runCatching {
    MediaMetadataRetriever().run { try { setDataSource(ctx, uri); extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0 } finally { release() } }
}.getOrDefault(0)

private fun mediaItem(c: Clip): MediaItem = MediaItem.Builder().setUri(Uri.parse(c.uri))
    .setClippingConfiguration(MediaItem.ClippingConfiguration.Builder().setStartPositionMs(c.startMs).setEndPositionMs(c.endMs).build()).build()

/** Up to 10 clips from the camera or gallery: reorder, trim, per-clip speed, preview, then one 1080×1920 MP4. */
@OptIn(UnstableApi::class)
@Composable
fun VideoEditorScreen(onBack: () -> Unit, onRecordMore: () -> Unit, onDone: () -> Unit) {
    val ctx = LocalContext.current
    val app = LocalAppState.current
    val cfg by app.config.collectAsState()
    val clips = app.videoClips
    var sel by remember { mutableIntStateOf(0) }
    var exporting by remember { mutableStateOf<Float?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    val galleryScope = rememberCoroutineScope()
    var importing by remember { mutableStateOf(false) }
    val gallery = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(VideoEdit.MAX_CLIPS)) { uris ->
        if (uris.isEmpty()) return@rememberLauncherForActivityResult
        // Copy clips into the app first: gallery access ends if the app is closed in the background, which broke
        // previews (black) and joining (FILE_NOT_FOUND).
        galleryScope.launch {
            importing = true
            val kept = withContext(Dispatchers.IO) { uris.take(VideoEdit.MAX_CLIPS).map { selo.Nachipa01.data.repo.MediaPrep.keep(ctx, it, true) } }
            val more = kept.filterNotNull().mapNotNull { u -> durationMs(ctx, u).takeIf { it > 0 }?.let { Clip(u.toString(), it) } }
            val next = VideoEdit.add(clips.toList(), more)
            error = when {
                kept.any { it == null } -> "Some clips couldn't be read. Try choosing them again."
                more.size > next.size - clips.size -> "Only ${VideoEdit.MAX_CLIPS} clips fit in one advert."
                else -> null
            }
            clips.clear(); clips.addAll(next)
            importing = false
        }
    }
    if (sel !in clips.indices) sel = (clips.size - 1).coerceAtLeast(0)
    val cur = clips.getOrNull(sel)
    var look by app.studioLook
    var transition by app.studioTransition
    var overlays by app.studioOverlays
    var tab by remember { mutableIntStateOf(0) }

    val player = remember { ExoPlayer.Builder(ctx).build().apply { repeatMode = Player.REPEAT_MODE_ONE } }
    DisposableEffect(player) { onDispose { player.release() } }
    // Live preview of the selected clip with the chosen look, transition and overlays (same effects as the export).
    LaunchedEffect(cur, look, transition, overlays) {
        if (cur == null) { player.stop(); return@LaunchedEffect }
        player.stop()
        runCatching { player.setVideoEffects(StudioRender.transition(transition) + StudioRender.look(look) + StudioRender.overlays(overlays)) }
        player.setMediaItem(mediaItem(cur)); player.playbackParameters = PlaybackParameters(cur.speed)
        player.volume = if (cur.muted) 0f else 1f; player.prepare(); player.playWhenReady = exporting == null
    }

    val total = VideoEdit.totalMs(clips)
    val problem = VideoEdit.problem(clips, cfg.videoMinSec, cfg.videoMaxSec)

    suspend fun export() {
        error = null
        val list = clips.toList()
        // A single untouched camera clip is already a portrait MP4: skip the re-encode.
        val single = list.singleOrNull()
        val styled = !look.isNone || transition != StudioEffects.Transition.NONE || !overlays.isEmpty
        app.studioEditMeta.value = StudioEffects.meta(list, look, transition, overlays, app.videoBackground.value.takeIf { cfg.studioVideoBackground })
        if (!styled && single != null && single.startMs == 0L && single.endMs == single.sourceMs && single.speed == 1f && single.uri.startsWith("file:")) {
            finish(app, Uri.parse(single.uri), single.outMs); onDone(); return
        }
        // A clip picked before this update may point at gallery access that has ended: say which one, don't fail later.
        val lost = withContext(Dispatchers.IO) { list.withIndex().filter { !selo.Nachipa01.data.repo.MediaPrep.readable(ctx, Uri.parse(it.value.uri)) }.map { it.index + 1 } }
        if (lost.isNotEmpty()) { error = "Clip ${lost.joinToString(", ")} can't be opened any more. Delete ${if (lost.size == 1) "it" else "them"} and add again from Record or Gallery."; return }
        exporting = 0f; player.pause()
        val out = File(selo.Nachipa01.data.repo.MediaPrep.mediaDir(ctx), "advert-${UUID.randomUUID()}.mp4")
        val items = list.map { c ->
            val (audio, video) = Effects.createExperimentalSpeedChangingEffect(ConstantSpeed(c.speed)).let { it.first to it.second }
            val fit = Presentation.createForWidthAndHeight(VideoEdit.OUT_WIDTH, VideoEdit.OUT_HEIGHT, Presentation.LAYOUT_SCALE_TO_FIT_WITH_CROP)
            EditedMediaItem.Builder(mediaItem(c)).setRemoveAudio(c.muted)
                .setEffects(if (c.speed == 1f) Effects(emptyList(), listOf(fit) + StudioRender.transition(transition))
                    else Effects(listOf(audio), listOf(video, fit) + StudioRender.transition(transition))).build()
        }
        val seq = EditedMediaItemSequence.Builder(items).experimentalSetForceAudioTrack(list.any { it.muted }).build()
        val composition = Composition.Builder(listOf(seq))
            .setEffects(Effects(emptyList(), StudioRender.look(look) + StudioRender.overlays(overlays))).build()
        val result = suspendCancellableCoroutine<String?> { cont ->
            val t = Transformer.Builder(ctx).setVideoMimeType(MimeTypes.VIDEO_H264).setAudioMimeType(MimeTypes.AUDIO_AAC)
                .addListener(object : Transformer.Listener {
                    override fun onCompleted(composition: Composition, exportResult: ExportResult) { if (cont.isActive) cont.resume(null) }
                    override fun onError(composition: Composition, exportResult: ExportResult, exportException: ExportException) {
                        if (cont.isActive) cont.resume(exportException.errorCodeName) }
                }).build()
            cont.invokeOnCancellation { t.cancel() }
            t.start(composition, out.absolutePath)
            // Poll progress on the main thread while the export runs.
            val h = android.os.Handler(android.os.Looper.getMainLooper()); val ph = ProgressHolder()
            h.post(object : Runnable { override fun run() {
                if (!cont.isActive) return
                if (t.getProgress(ph) == Transformer.PROGRESS_STATE_AVAILABLE) exporting = ph.progress / 100f
                h.postDelayed(this, 250)
            } })
        }
        exporting = null
        if (result == null) { finish(app, Uri.fromFile(out), total); onDone() }
        else { out.delete(); error = "We couldn't put your clips together ($result). Try fewer clips or record again." }
    }
    val scope = rememberCoroutineScope()

    Column(Modifier.fillMaxSize().background(Color(0xFF111111))) {
        Row(Modifier.fillMaxWidth().statusBarsPadding().padding(8.dp), verticalAlignment = Alignment.CenterVertically) {
            IconButton(onBack, enabled = exporting == null) { Icon(Icons.Outlined.ArrowBack, "Back", tint = Color.White) }
            Column(Modifier.weight(1f)) {
                Text("Edit your advert", color = Color.White, fontWeight = FontWeight.ExtraBold, fontSize = 17.sp)
                Text("${clips.size}/${VideoEdit.MAX_CLIPS} clips · ${VideoEdit.fmt(total)} (${cfg.videoMinSec}–${cfg.videoMaxSec}s)", color = Color(0xFFBBBBBB), fontSize = 12.sp)
            }
        }
        Box(Modifier.weight(1f).fillMaxWidth().padding(horizontal = 40.dp).clip(RoundedCornerShape(14.dp)).background(Color.Black), contentAlignment = Alignment.Center) {
            AndroidView({ PlayerView(it).apply { useController = false; resizeMode = AspectRatioFrameLayout.RESIZE_MODE_FIT; this.player = player } }, Modifier.fillMaxSize())
            if (cur == null) Text("No clips yet", color = Color.White)
            if (cur?.muted == true) Text("Sound off below 0.5×", color = Color.White, fontSize = 11.sp,
                modifier = Modifier.align(Alignment.TopCenter).padding(8.dp).background(Color.Black.copy(.6f), RoundedCornerShape(8.dp)).padding(horizontal = 8.dp, vertical = 3.dp))
            exporting?.let { p ->
                Column(Modifier.fillMaxSize().background(Color.Black.copy(.7f)), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
                    CircularProgressIndicator({ p }, color = Selo.Red, trackColor = Color.White.copy(.2f))
                    Text("Putting your advert together… ${(p * 100).toInt()}%", color = Color.White, modifier = Modifier.padding(top = 10.dp))
                }
            }
        }
        // clip strip
        Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(10.dp), verticalAlignment = Alignment.CenterVertically) {
            clips.forEachIndexed { i, c ->
                Column(Modifier.padding(end = 8.dp).width(64.dp).clip(RoundedCornerShape(10.dp)).background(if (i == sel) Selo.Red else Color(0xFF2A2A2A))
                    .clickable { sel = i }.padding(6.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                    Icon(if (c.front) Icons.Outlined.Face else Icons.Outlined.Videocam, null, tint = Color.White, modifier = Modifier.size(20.dp))
                    Text("${i + 1}", color = Color.White, fontWeight = FontWeight.Bold, fontSize = 12.sp)
                    Text(VideoEdit.fmt(c.outMs), color = Color.White, fontSize = 10.sp)
                    if (c.speed != 1f) Text("${c.speed}×", color = Color.White, fontSize = 10.sp)
                }
            }
            if (VideoEdit.canAdd(clips)) {
                Column(Modifier.padding(end = 8.dp).width(64.dp).clip(RoundedCornerShape(10.dp)).border(1.dp, Color.White.copy(.4f), RoundedCornerShape(10.dp))
                    .clickable(enabled = exporting == null) { onRecordMore() }.padding(6.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                    Icon(Icons.Outlined.Videocam, null, tint = Color.White); Text("Record", color = Color.White, fontSize = 10.sp)
                }
                Column(Modifier.width(64.dp).clip(RoundedCornerShape(10.dp)).border(1.dp, Color.White.copy(.4f), RoundedCornerShape(10.dp))
                    .clickable(enabled = exporting == null) { gallery.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.VideoOnly)) }.padding(6.dp),
                    horizontalAlignment = Alignment.CenterHorizontally) {
                    Icon(Icons.Outlined.VideoLibrary, null, tint = Color.White); Text("Gallery", color = Color.White, fontSize = 10.sp)
                }
            }
        }
        // tools: the selected clip, or the advert's style
        TabRow(tab, containerColor = Color(0xFF1C1C1C), contentColor = Color.White) {
            (listOf("Clip", "Look", "Text & badges", "Transition") + if (cfg.studioVideoBackground) listOf("Background") else emptyList()).forEachIndexed { i, t ->
                Tab(tab == i, { tab = i }, text = { Text(t, fontSize = 12.sp, maxLines = 1) }, enabled = exporting == null)
            }
        }
        if (tab == 0 && cur != null) Column(Modifier.fillMaxWidth().background(Color(0xFF1C1C1C)).padding(horizontal = 14.dp, vertical = 8.dp).verticalScroll(rememberScrollState())) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("Clip ${sel + 1}", color = Color.White, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
                IconButton({ clips.setAll(VideoEdit.move(clips.toList(), sel, sel - 1)); sel-- }, enabled = sel > 0 && exporting == null) {
                    Icon(Icons.Outlined.ChevronLeft, "Move earlier", tint = Color.White) }
                IconButton({ clips.setAll(VideoEdit.move(clips.toList(), sel, sel + 1)); sel++ }, enabled = sel < clips.size - 1 && exporting == null) {
                    Icon(Icons.Outlined.ChevronRight, "Move later", tint = Color.White) }
                IconButton({ clips.setAll(VideoEdit.remove(clips.toList(), sel)) }, enabled = exporting == null) { Icon(Icons.Outlined.Delete, "Remove clip", tint = Color.White) }
            }
            Text("Trim ${VideoEdit.fmt(cur.startMs)} – ${VideoEdit.fmt(cur.endMs)}", color = Color(0xFFBBBBBB), fontSize = 12.sp)
            RangeSlider(cur.startMs.toFloat()..cur.endMs.toFloat(), { r -> clips[sel] = VideoEdit.trim(cur, r.start.toLong(), r.endInclusive.toLong()) },
                valueRange = 0f..cur.sourceMs.toFloat(), enabled = exporting == null, colors = SliderDefaults.colors(thumbColor = Selo.Red, activeTrackColor = Selo.Red))
            Row(Modifier.horizontalScroll(rememberScrollState()), verticalAlignment = Alignment.CenterVertically) {
                Text("Speed", color = Color.White, fontSize = 12.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(end = 6.dp))
                VideoEdit.SPEEDS.forEach { s ->
                    val on = s == cur.speed
                    Text("${if (s % 1f == 0f) s.toInt() else s}×", color = if (on) Color.Black else Color.White, fontSize = 12.sp, fontWeight = FontWeight.Bold,
                        modifier = Modifier.padding(horizontal = 3.dp).clip(RoundedCornerShape(12.dp)).background(if (on) Color.White else Color(0xFF333333))
                            .clickable(enabled = exporting == null) { clips[sel] = VideoEdit.setSpeed(cur, s) }.padding(horizontal = 10.dp, vertical = 5.dp))
                }
            }
        }
        if (tab == 1) ChipRow("Look", StudioEffects.LOOKS, { it.label }, look, exporting == null) { look = it }
        if (tab == 2) OverlayTools(overlays, app.session.value?.fullName, exporting == null) { overlays = it }
        if (tab == 3) ChipRow("Between clips", StudioEffects.Transition.entries, { it.label }, transition, exporting == null) { transition = it }
        if (tab == 4) VideoBackgroundTools(app.videoBackground.value) { app.videoBackground.value = it }
        Column(Modifier.fillMaxWidth().navigationBarsPadding().padding(12.dp)) {
            (error ?: problem ?: if (importing) "Adding your clips…" else null)?.let { Text(it, color = Color(0xFFFFB4BE), fontSize = 12.sp, modifier = Modifier.padding(bottom = 6.dp)) }
            Button({ scope.launch { export() } }, Modifier.fillMaxWidth().height(50.dp), enabled = problem == null && exporting == null,
                colors = ButtonDefaults.buttonColors(containerColor = Selo.Red)) { Text("Next — let AI write the listing", fontWeight = FontWeight.Bold) }
        }
    }
}

/** Video background: chosen here, produced on our servers after posting (it can't be previewed live on the phone). */
@Composable
private fun VideoBackgroundTools(value: StudioEffects.Background?, onPick: (StudioEffects.Background?) -> Unit) {
    Column(Modifier.fillMaxWidth().background(Color.White).padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(value?.let { "Background: ${it.label}" } ?: "Original background", fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
            if (value != null) TextButton({ onPick(null) }) { Text("Keep original", color = Selo.Red) }
        }
        BgRow("Colours", StudioEffects.COLOURS, value) { onPick(it) }
        BgRow("Scenes", StudioEffects.SCENES, value) { onPick(it) }
        BgRow("Soft focus", listOf(StudioEffects.Blur), value) { onPick(it) }
        Text("We cut the product out and add this background on our servers after you post. It takes a few minutes; " +
            "if the product can't be cut out cleanly, your video keeps its original background.", color = Selo.Mute, fontSize = 11.sp)
    }
}

@Composable
private fun <T> ChipRow(label: String, items: List<T>, text: (T) -> String, value: T, enabled: Boolean, onPick: (T) -> Unit) {
    Row(Modifier.fillMaxWidth().background(Color(0xFF1C1C1C)).horizontalScroll(rememberScrollState()).padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(label, color = Color.White, fontSize = 12.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(end = 6.dp))
        items.forEach { o ->
            val on = o == value
            Text(text(o), color = if (on) Color.Black else Color.White, fontSize = 12.sp, fontWeight = FontWeight.Bold,
                modifier = Modifier.padding(horizontal = 3.dp).clip(RoundedCornerShape(12.dp)).background(if (on) Color.White else Color(0xFF333333))
                    .clickable(enabled = enabled) { onPick(o) }.padding(horizontal = 10.dp, vertical = 6.dp))
        }
    }
}

/** Price tag, badge, seller name and up to 3 stickers; each pops in on its own beat in the advert. */
@Composable
private fun OverlayTools(o: StudioEffects.Overlays, sellerName: String?, enabled: Boolean, onChange: (StudioEffects.Overlays) -> Unit) {
    var priceRaw by remember { mutableStateOf(o.price?.removePrefix("K ") ?: "") }
    var pctRaw by remember { mutableStateOf(if (o.pct > 0) o.pct.toString() else "") }
    val field = OutlinedTextFieldDefaults.colors(focusedTextColor = Color.White, unfocusedTextColor = Color.White, focusedBorderColor = Selo.Red,
        unfocusedBorderColor = Color(0xFF555555), focusedLabelColor = Color.White, unfocusedLabelColor = Color(0xFFBBBBBB))
    Column(Modifier.fillMaxWidth().background(Color(0xFF1C1C1C)).padding(horizontal = 12.dp, vertical = 6.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(priceRaw, { v -> priceRaw = v.take(12); onChange(o.copy(price = StudioEffects.priceText(priceRaw))) }, Modifier.weight(1f),
                label = { Text("Price tag (K)") }, singleLine = true, enabled = enabled, colors = field,
                keyboardOptions = androidx.compose.foundation.text.KeyboardOptions(keyboardType = androidx.compose.ui.text.input.KeyboardType.Decimal))
            Spacer(Modifier.width(8.dp))
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.clickable(enabled = enabled && !sellerName.isNullOrBlank()) {
                onChange(o.copy(sellerName = if (o.sellerName.isNullOrBlank()) sellerName else null)) }) {
                Checkbox(!o.sellerName.isNullOrBlank(), null, enabled = enabled && !sellerName.isNullOrBlank())
                Text("Show my name", color = Color.White, fontSize = 12.sp)
            }
        }
        ChipRow("Badge", StudioEffects.Badge.entries, { it.label }, o.badge, enabled) { onChange(o.copy(badge = it)) }
        if (o.badge == StudioEffects.Badge.PERCENT_OFF) OutlinedTextField(pctRaw, { v -> pctRaw = v.filter(Char::isDigit).take(2)
                onChange(o.copy(pct = pctRaw.toIntOrNull() ?: 0)) }, Modifier.fillMaxWidth(), label = { Text("Discount %") }, singleLine = true, enabled = enabled, colors = field,
            keyboardOptions = androidx.compose.foundation.text.KeyboardOptions(keyboardType = androidx.compose.ui.text.input.KeyboardType.Number))
        Row(Modifier.horizontalScroll(rememberScrollState()).padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            Text("Stickers", color = Color.White, fontSize = 12.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(end = 6.dp))
            StudioEffects.STICKERS.forEach { s ->
                val on = s in o.stickers
                Text(s, fontSize = 22.sp, modifier = Modifier.padding(horizontal = 3.dp).clip(RoundedCornerShape(10.dp)).background(if (on) Color.White else Color(0xFF333333))
                    .clickable(enabled = enabled && (on || o.stickers.size < StudioEffects.MAX_STICKERS)) {
                        onChange(o.copy(stickers = if (on) o.stickers - s else o.stickers + s)) }.padding(6.dp))
            }
        }
    }
}

private fun finish(app: selo.Nachipa01.ui.AppState, uri: Uri, ms: Long) {
    app.capturedMedia.clear(); app.capturedMedia.add(uri); app.listingMediaType.value = "video"; app.videoDurationMs.value = ms
}

private fun <T> MutableList<T>.setAll(next: List<T>) { clear(); addAll(next) }

@UnstableApi
private class ConstantSpeed(private val speed: Float) : SpeedProvider {
    override fun getSpeed(timeUs: Long): Float = speed
    override fun getNextSpeedChangeTimeUs(timeUs: Long): Long = C.TIME_UNSET
}
