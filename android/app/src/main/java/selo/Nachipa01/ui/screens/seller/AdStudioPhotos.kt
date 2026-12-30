package selo.Nachipa01.ui.screens.seller

import android.content.Context
import android.graphics.Bitmap
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import coil3.SingletonImageLoader
import coil3.network.HttpException
import coil3.request.CachePolicy
import coil3.request.ErrorResult
import coil3.request.ImageRequest
import coil3.request.SuccessResult
import coil3.request.allowHardware
import coil3.size.Precision
import coil3.toBitmap
import com.google.android.gms.common.moduleinstall.ModuleInstall
import com.google.android.gms.common.moduleinstall.ModuleInstallRequest
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.segmentation.subject.SubjectSegmentation
import com.google.mlkit.vision.segmentation.subject.SubjectSegmenter
import com.google.mlkit.vision.segmentation.subject.SubjectSegmenterOptions
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import selo.Nachipa01.domain.adstudio.AdAssets
import selo.Nachipa01.domain.adstudio.AdDesign

/** Why a photo couldn't be opened; each has its own message so the seller knows what to do. */
enum class PhotoFault { OFFLINE, SLOW, MISSING, UNREADABLE }
class PhotoLoad(val bitmap: Bitmap?, val fault: PhotoFault? = null)

/** A photo the studio wants: [id] is its web address, or the phone's own address for photos the seller added ([own]). */
data class StudioSlot(val id: String, val own: Boolean, val source: AdAssets.Source? = null, val fault: PhotoFault? = null) {
    val ready get() = source != null
    val failed get() = source == null && fault != null
    val pending get() = source == null && fault == null
}

/** Longest a single photo may take before it is reported as failed (the studio is usable meanwhile). */
internal const val PHOTO_TIMEOUT_MS = 15_000L
/** Marks a photo the server listed without an address. */
internal const val NO_ADDRESS = "no-address:"
private const val CUTOUT_TIMEOUT_MS = 20_000L

/**
 * The studio's photos. All of them load side by side, each with its own time limit, and appear as they arrive; product
 * cut-outs follow in the background. Every photo ends as ready or failed: nothing here can stay "loading" for ever.
 * Loading and image work run in the background; every change to [slots] is made under one lock, so photos that finish
 * together can't overwrite each other's result.
 */
class StudioPhotos(
    private val scope: CoroutineScope,
    private val load: suspend (String) -> PhotoLoad,
    /** Null for property photos, which are never cut out. */
    private val cutout: (suspend (Bitmap) -> Bitmap?)?,
    private val timeoutMs: Long = PHOTO_TIMEOUT_MS,
    private val work: CoroutineDispatcher = Dispatchers.Default,
) {
    var slots by mutableStateOf<List<StudioSlot>>(emptyList()); private set
    /** Photos still waiting for their cut-out. */
    var cutting by mutableStateOf(0); private set
    val assets: AdAssets? by derivedStateOf { slots.mapNotNull { it.source }.takeIf { it.isNotEmpty() }?.let { AdAssets(it) } }
    val pending get() = slots.count { it.pending }
    val failed get() = slots.filter { it.failed }
    private val jobs = HashMap<String, Job>()
    private val oneCutoutAtATime = Mutex()

    /** Shows exactly these photos, keeping any that are already loaded or on their way. */
    @Synchronized fun show(urls: List<String>, own: List<String>) {
        val had = slots.associateBy { it.id }
        slots = (urls.map { StudioSlot(it, false) } + own.map { StudioSlot(it, true) }).distinctBy { it.id }.map { had[it.id] ?: it }
        val ids = slots.map { it.id }.toSet()
        (jobs.keys - ids).forEach { jobs.remove(it)?.cancel() }
        slots.filter { it.pending && it.id !in jobs }.forEach { start(it.id) }
    }

    @Synchronized fun retryFailed() {
        val ids = failed.map { it.id }
        slots = slots.map { if (it.failed) it.copy(fault = null) else it }
        ids.forEach { start(it) }
    }

    @Synchronized private fun start(id: String) {
        jobs[id]?.cancel()
        jobs[id] = scope.launch {
            // The load runs on its own scope: a call that ignores cancellation (a stuck socket or photo provider) can't hold up the time limit.
            val running = detached.async { if (id.startsWith(NO_ADDRESS)) PhotoLoad(null, PhotoFault.MISSING) else load(id) }
            val got = try {
                withTimeoutOrNull(timeoutMs) { running.await() } ?: PhotoLoad(null, PhotoFault.SLOW)
            } catch (e: CancellationException) { throw e } catch (e: Throwable) { PhotoLoad(null, PhotoFault.UNREADABLE) } finally { running.cancel() }
            val source = got.bitmap?.let { b -> withContext(work) { runCatching { AdAssets.source(b, null) }.getOrNull() } }
            set(id) { it.copy(source = source, fault = if (source == null) got.fault ?: PhotoFault.UNREADABLE else null) }
            if (source == null || cutout == null) return@launch
            count(1)
            try {
                val cut = oneCutoutAtATime.withLock {
                    val c = detached.async { cutout.invoke(source.photo) }
                    try { withTimeoutOrNull(CUTOUT_WAIT_MS) { c.await() } } catch (e: CancellationException) { throw e } catch (e: Throwable) { null } finally { c.cancel() }
                } ?: return@launch
                val withCut = withContext(work) { runCatching { AdAssets.source(source.photo, cut) }.getOrNull() }
                if (withCut?.subject != null) set(id) { it.copy(source = withCut) }
            } finally { count(-1) }
        }
    }

    @Synchronized private fun set(id: String, f: (StudioSlot) -> StudioSlot) { slots = slots.map { if (it.id == id) f(it) else it } }

    @Synchronized private fun count(by: Int) { cutting += by }

    private companion object {
        val detached = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        /** Includes a first-time download of the cut-out tool. */
        const val CUTOUT_WAIT_MS = 45_000L + CUTOUT_TIMEOUT_MS
    }
}

/**
 * What can be played and exported now: shots whose photo has arrived, pointing into the loaded photos only. A shot whose
 * photo is still loading or failed is left out (and kept in the seller's design); if that leaves nothing, the shots use the first photo.
 */
internal fun AdDesign.playable(slots: List<StudioSlot>): AdDesign {
    val at = HashMap<Int, Int>(); slots.forEachIndexed { i, s -> if (s.ready) at[i] = at.size }
    val kept = shots.mapNotNull { s -> at[s.source]?.let { s.copy(source = it) } }
    return copy(shots = kept.ifEmpty { shots.take(1).map { it.copy(source = 0) } })
}

/** Where shot [i] starts in the playable ad (shots still waiting for their photo take no time). */
internal fun AdDesign.startOf(i: Int, slots: List<StudioSlot>): Float =
    shots.take(i).filter { slots.getOrNull(it.source)?.ready == true }.sumOf { it.seconds.toDouble() }.toFloat()

/**
 * Keeps each shot on its own photo when the list of photos changes. A photo whose address was corrected on the server
 * keeps its place in the listing, so shots follow it there.
 */
internal fun AdDesign.followPhotos(old: List<String>, new: List<String>, sameListingCount: Boolean): AdDesign {
    if (old == new || old.isEmpty()) return this
    val moved = shots.mapNotNull { s ->
        val id = old.getOrNull(s.source) ?: return@mapNotNull null
        val to = new.indexOf(id).takeIf { it >= 0 } ?: s.source.takeIf { sameListingCount && it in new.indices } ?: return@mapNotNull null
        s.copy(source = to)
    }
    return copy(shots = moved.ifEmpty { shots.take(1).map { it.copy(source = 0) } })
}

/** Plain words for photos that didn't open. */
internal fun faultMessage(failed: List<StudioSlot>, total: Int, what: String): String {
    val n = failed.size
    val which = when { n == total && n == 1 -> "The photo of your $what"; n == total -> "None of the $n photos of your $what"; n == 1 -> "1 of your $total photos"; else -> "$n of your $total photos" }
    val none = n == total && n > 1
    val could = if (none) "could be opened" else "couldn't be opened"
    val why = when (failed.mapNotNull { it.fault }.groupingBy { it }.eachCount().maxByOrNull { it.value }?.key) {
        PhotoFault.OFFLINE -> "Check your internet connection and try again."
        PhotoFault.SLOW -> "Your connection is slow right now. Try again."
        PhotoFault.MISSING -> "The server doesn't have ${if (n == 1) "it" else "them"} at the saved address. Try again, or add ${if (n == 1) "it" else "them"} from your phone."
        else -> "Try again, or add ${if (n == 1) "it" else "them"} from your phone."
    }
    return "$which $could. $why"
}

/* ---------------------------------------------------------------- loading and cut-outs on the phone */

/** The longest side the studio needs: ads are exported at 1280. */
private const val MAX_SIDE = 1280

/** Loads a web or phone photo, already reduced to the size needed. Web photos come from the phone's image cache when seen before. */
internal suspend fun loadStudioPhoto(ctx: Context, address: String): PhotoLoad {
    val req = ImageRequest.Builder(ctx).data(address).size(MAX_SIDE, MAX_SIDE).precision(Precision.INEXACT)
        .allowHardware(false)                       // the renderer draws on software canvases too
        .memoryCachePolicy(CachePolicy.DISABLED)    // large copies would push the feed's thumbnails out of memory
        .build()
    return when (val r = SingletonImageLoader.get(ctx).execute(req)) {
        is SuccessResult -> PhotoLoad(r.image.toBitmap())
        is ErrorResult -> PhotoLoad(null, faultOf(r.throwable))
    }
}

internal fun faultOf(e: Throwable): PhotoFault = when (e) {
    is HttpException -> if (e.response.code in listOf(400, 401, 403, 404, 410)) PhotoFault.MISSING else PhotoFault.UNREADABLE
    is java.net.SocketTimeoutException -> PhotoFault.SLOW
    is java.io.FileNotFoundException -> PhotoFault.UNREADABLE
    // ImageDecoder.DecodeException (Android 9+) is an IOException too, but the photo itself is at fault, not the connection.
    is java.io.IOException if e.javaClass.simpleName == "DecodeException" -> PhotoFault.UNREADABLE
    is java.io.IOException -> PhotoFault.OFFLINE
    else -> PhotoFault.UNREADABLE
}

/** Product cut-outs with ML Kit on the phone. Returns null (framed-card style) if the tool isn't available. */
internal class StudioCutter(private val ctx: Context) {
    private var tool: SubjectSegmenter? = null
    private var unavailable = false

    private suspend fun tool(): SubjectSegmenter? {
        tool?.let { return it }; if (unavailable) return null
        val seg = SubjectSegmentation.getClient(SubjectSegmenterOptions.Builder().enableForegroundBitmap().build())
        val mi = ModuleInstall.getClient(ctx)
        suspend fun have() = mi.areModulesAvailable(seg).await().areModulesAvailable()
        val ready = withTimeoutOrNull(45_000) {
            if (have()) return@withTimeoutOrNull true
            mi.installModules(ModuleInstallRequest.newBuilder().addApi(seg).build()).await()
            while (!have()) delay(1_500)
            true
        } == true
        if (!ready) { unavailable = true; return null }
        return seg.also { tool = it }
    }

    suspend fun cut(b: Bitmap): Bitmap? = try {
        tool()?.let { t -> withTimeoutOrNull(CUTOUT_TIMEOUT_MS) { t.process(InputImage.fromBitmap(b, 0)).await().foregroundBitmap } }
    } catch (e: CancellationException) { throw e } catch (e: Throwable) { unavailable = tool == null; null }
}
