package selo.Nachipa01.data.repo

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Build
import androidx.exifinterface.media.ExifInterface
import java.io.File
import java.util.UUID

/**
 * Prepares listing media on the phone before upload, keeping it high quality but much smaller:
 *  - photos: at most 2560 px, upright, JPEG 90 (a 12–50 MP camera photo of 4–10 MB becomes ~0.6–1.5 MB);
 *  - videos: re-encoded to 1080p H.264 at 8 Mbps only when larger than that (a 4K clip at 50 Mbps shrinks ~6×);
 *  - video frames: scored for sharpness so the AI and the cover only use clear frames.
 */
object MediaPrep {
    /** 2560 px long edge (~5 MP) at JPEG 90: sharp on any phone or desktop screen, typically 0.6–1.5 MB instead of 4–10 MB. */
    const val MAX_PHOTO_PX = 2560
    const val PHOTO_QUALITY = 90
    /** Video frames: the first becomes the listing cover, so they are kept at 1280 px. */
    const val FRAME_PX = 1280
    /** Videos: 1080p H.264 at 8 Mbps (high quality for 1080p). Smaller or already-efficient videos are left untouched. */
    const val VIDEO_MAX_SHORT_SIDE = 1080
    const val VIDEO_BITRATE = 8_000_000

    fun isVideo(ctx: Context, uri: Uri): Boolean {
        val t = runCatching { ctx.contentResolver.getType(uri) }.getOrNull()
        return t?.startsWith("video/") == true || uri.toString().let { it.endsWith(".mp4") || it.endsWith(".mov") || it.endsWith(".webm") || it.contains("/video/") }
    }

    /** A resized, upright JPEG copy of [uri] in the cache directory (returned as-is if it can't be decoded). */
    fun photoForUpload(ctx: Context, uri: Uri): File? = runCatching {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        ctx.contentResolver.openInputStream(uri)!!.use { BitmapFactory.decodeStream(it, null, bounds) }
        if (bounds.outWidth <= 0) return null
        var sample = 1
        while (maxOf(bounds.outWidth, bounds.outHeight) / (sample * 2) >= MAX_PHOTO_PX) sample *= 2
        val raw = ctx.contentResolver.openInputStream(uri)!!.use { BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = sample }) } ?: return null
        val rotation = runCatching { ctx.contentResolver.openInputStream(uri)!!.use { ExifInterface(it).rotationDegrees } }.getOrDefault(0)
        // Already small, upright JPEG: upload as-is (re-saving would only lose quality).
        val size = runCatching { ctx.contentResolver.openFileDescriptor(uri, "r")?.use { it.statSize } }.getOrNull() ?: Long.MAX_VALUE
        if (maxOf(bounds.outWidth, bounds.outHeight) <= MAX_PHOTO_PX && rotation == 0 && bounds.outMimeType == "image/jpeg" && size < 1_500_000) return null
        val k = minOf(1f, MAX_PHOTO_PX.toFloat() / maxOf(raw.width, raw.height))
        val m = Matrix().apply { if (k < 1f) postScale(k, k); if (rotation != 0) postRotate(rotation.toFloat()) }
        val out = if (k < 1f || rotation != 0) Bitmap.createBitmap(raw, 0, 0, raw.width, raw.height, m, true) else raw
        val f = File(ctx.cacheDir, "upload-${UUID.randomUUID()}.jpg")
        f.outputStream().use { out.compress(Bitmap.CompressFormat.JPEG, PHOTO_QUALITY, it) }
        if (out !== raw) raw.recycle()
        out.recycle()
        f
    }.getOrNull()

    /**
     * Sharpness: variance of a Laplacian over a 96-px greyscale thumbnail. Higher = sharper; motion blur and
     * out-of-focus frames score low. Cheap enough to run on every candidate frame.
     */
    fun sharpness(b: Bitmap): Double {
        val s = 96
        val t = Bitmap.createScaledBitmap(b, s, maxOf(8, s * b.height / maxOf(1, b.width)), true)
        val w = t.width; val h = t.height
        val px = IntArray(w * h); t.getPixels(px, 0, w, 0, 0, w, h)
        if (t !== b) t.recycle()
        val g = DoubleArray(px.size) { val p = px[it]; 0.299 * ((p shr 16) and 255) + 0.587 * ((p shr 8) and 255) + 0.114 * (p and 255) }
        var sum = 0.0; var sq = 0.0; var n = 0
        for (y in 1 until h - 1) for (x in 1 until w - 1) {
            val i = y * w + x
            val l = 4 * g[i] - g[i - 1] - g[i + 1] - g[i - w] - g[i + w]
            sum += l; sq += l * l; n++
        }
        if (n == 0) return 0.0
        val mean = sum / n
        return sq / n - mean * mean
    }

    /** Decodes a frame already scaled to [FRAME_PX] where the OS supports it (much faster than full-size decode). */
    fun frameAt(r: MediaMetadataRetriever, timeUs: Long): Bitmap? =
        if (Build.VERSION.SDK_INT >= 27) r.getScaledFrameAtTime(timeUs, MediaMetadataRetriever.OPTION_CLOSEST_SYNC, FRAME_PX, FRAME_PX)
        else r.getFrameAtTime(timeUs, MediaMetadataRetriever.OPTION_CLOSEST_SYNC)?.let { b ->
            val m = maxOf(b.width, b.height); if (m <= FRAME_PX) b else Bitmap.createScaledBitmap(b, b.width * FRAME_PX / m, b.height * FRAME_PX / m, true).also { b.recycle() }
        }

    /**
     * Keeps the clear frames: drops those far blurrier than the clip's typical frame, then spreads [n] across the
     * clip in time order so the AI sees the whole product. Pure, unit-tested.
     */
    fun pickFrames(scores: List<Double>, n: Int = 8): List<Int> {
        if (scores.isEmpty()) return emptyList()
        val median = scores.sorted()[scores.size / 2]
        val clear = scores.indices.filter { scores[it] >= median * 0.35 }.ifEmpty { scores.indices.toList() }
        if (clear.size <= n) return clear
        return List(n) { clear[Math.round(it * (clear.size - 1).toDouble() / (n - 1)).toInt()] }.distinct()
    }

    /** Whether [uri] needs re-encoding: taller/wider than 1080p or a bitrate well above 8 Mbps. */
    fun videoNeedsCompression(ctx: Context, uri: Uri): Boolean = runCatching {
        val r = MediaMetadataRetriever(); try {
            r.setDataSource(ctx, uri)
            val w = r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)?.toIntOrNull() ?: 0
            val h = r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)?.toIntOrNull() ?: 0
            val br = r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_BITRATE)?.toLongOrNull() ?: 0
            minOf(w, h) > VIDEO_MAX_SHORT_SIDE || br > VIDEO_BITRATE * 13 / 10
        } finally { r.release() }
    }.getOrDefault(false)

    /**
     * Re-encodes a video to at most 1080p (short side) H.264 at 8 Mbps with AAC audio, keeping orientation and frame
     * rate. Uses the phone's hardware encoder. Returns null (upload the original) if it fails or isn't smaller.
     */
    suspend fun compressVideo(ctx: Context, uri: Uri, onProgress: (Float) -> Unit = {}): File? {
        if (!videoNeedsCompression(ctx, uri)) return null
        val out = File(ctx.cacheDir, "upload-${UUID.randomUUID()}.mp4")
        val ok = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Main) {
            kotlinx.coroutines.suspendCancellableCoroutine<Boolean> { cont ->
                val encoder = androidx.media3.transformer.DefaultEncoderFactory.Builder(ctx.applicationContext)
                    .setRequestedVideoEncoderSettings(androidx.media3.transformer.VideoEncoderSettings.Builder().setBitrate(VIDEO_BITRATE).build())
                    .setEnableFallback(true).build()
                val item = androidx.media3.transformer.EditedMediaItem.Builder(androidx.media3.common.MediaItem.fromUri(uri))
                    .setEffects(androidx.media3.transformer.Effects(emptyList(), listOf(androidx.media3.effect.Presentation.createForShortSide(VIDEO_MAX_SHORT_SIDE))))
                    .build()
                val t = androidx.media3.transformer.Transformer.Builder(ctx.applicationContext)
                    .setVideoMimeType(androidx.media3.common.MimeTypes.VIDEO_H264).setAudioMimeType(androidx.media3.common.MimeTypes.AUDIO_AAC)
                    .setEncoderFactory(encoder)
                    .addListener(object : androidx.media3.transformer.Transformer.Listener {
                        override fun onCompleted(composition: androidx.media3.transformer.Composition, result: androidx.media3.transformer.ExportResult) { if (cont.isActive) cont.resume(true) {} }
                        override fun onError(composition: androidx.media3.transformer.Composition, result: androidx.media3.transformer.ExportResult, e: androidx.media3.transformer.ExportException) { if (cont.isActive) cont.resume(false) {} }
                    }).build()
                t.start(item, out.absolutePath)
                val handler = android.os.Handler(android.os.Looper.getMainLooper())
                val holder = androidx.media3.transformer.ProgressHolder()
                val tick = object : Runnable { override fun run() {
                    if (!cont.isActive) return
                    if (t.getProgress(holder) == androidx.media3.transformer.Transformer.PROGRESS_STATE_AVAILABLE) onProgress(holder.progress / 100f)
                    handler.postDelayed(this, 300)
                } }
                handler.post(tick)
                cont.invokeOnCancellation { handler.post { t.cancel() } }
            }
        }
        val original = runCatching { ctx.contentResolver.openFileDescriptor(uri, "r")?.use { it.statSize } }.getOrNull() ?: Long.MAX_VALUE
        return if (ok && out.length() in 1 until original) out else { out.delete(); null }
    }

    /** Where listing photos, clips and exports live until the listing is published (survives the app being closed). */
    fun mediaDir(ctx: Context): File = File(ctx.filesDir, "captures/listing").apply { mkdirs() }

    /**
     * Copies a gallery pick into the app's own storage. Gallery access ends when the app is closed in the background,
     * which left drafts pointing at photos and clips the app could no longer read ("can't be read", black previews,
     * FILE_NOT_FOUND when joining clips). Our own copy stays readable. Returns null if the pick can't be read now.
     */
    fun keep(ctx: Context, uri: Uri, video: Boolean): Uri? = runCatching {
        if (uri.scheme == "file" && uri.path?.startsWith(ctx.filesDir.path) == true) return uri
        val f = File(mediaDir(ctx), "${if (video) "clip" else "photo"}-${UUID.randomUUID()}.${if (video) "mp4" else "jpg"}")
        ctx.contentResolver.openInputStream(uri)!!.use { i -> f.outputStream().use { o -> i.copyTo(o, 256 * 1024) } }
        if (f.length() == 0L) { f.delete(); null } else Uri.fromFile(f)
    }.getOrNull()

    /** True if the app can still open this photo or clip. */
    fun readable(ctx: Context, uri: Uri): Boolean = runCatching { ctx.contentResolver.openInputStream(uri)!!.use { it.read() >= 0 } }.getOrDefault(false)

    /** Removes kept media and upload copies older than 7 days (drafts are not kept that long). Call off the main thread. */
    fun cleanUp(ctx: Context) {
        val cutoff = System.currentTimeMillis() - 7 * 86_400_000L
        val kept: List<File> = mediaDir(ctx).listFiles()?.toList() ?: emptyList()
        val temp: List<File> = ctx.cacheDir.listFiles()?.filter { f -> f.name.startsWith("upload-") || f.name.startsWith("listing-") } ?: emptyList()
        for (f in kept + temp) if (f.isFile && f.lastModified() < cutoff) f.delete()
    }
}
