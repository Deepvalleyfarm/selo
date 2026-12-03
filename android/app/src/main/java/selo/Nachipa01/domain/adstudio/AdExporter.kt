package selo.Nachipa01.domain.adstudio

import android.graphics.Bitmap
import android.graphics.Canvas
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import android.media.MediaMuxer
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import java.io.File
import java.io.FileOutputStream

/**
 * Renders a finished ad to an H.264 MP4 on the phone: each frame is drawn by [AdRenderer] straight onto the hardware
 * encoder's input surface (no external service, no upload needed to make the video). Timestamps are assigned from the
 * frame number so the video plays at exactly [fps] whatever the phone's speed.
 */
object AdExporter {
    class Result(val video: File, val poster: File, val width: Int, val height: Int, val seconds: Float)

    suspend fun export(design: AdDesign, assets: AdAssets, outDir: File, longSide: Int = 1280, fps: Int = 30, onProgress: (Float) -> Unit = {}): Result = withContext(Dispatchers.Default) {
        val (w, h) = design.size(longSide)
        val total = (design.totalSeconds * fps).toInt().coerceAtLeast(fps)
        outDir.mkdirs()
        val video = File(outDir, "selo-ad-${System.currentTimeMillis()}.mp4"); val poster = File(outDir, video.nameWithoutExtension + ".jpg")
        val format = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, w, h).apply {
            setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface)
            setInteger(MediaFormat.KEY_BIT_RATE, (w * h * fps * 0.18f).toInt().coerceIn(3_000_000, 12_000_000))
            setInteger(MediaFormat.KEY_FRAME_RATE, fps); setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 1)
        }
        val codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC)
        codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
        val surface = codec.createInputSurface(); codec.start()
        val muxer = MediaMuxer(video.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
        val renderer = AdRenderer(design, assets)
        val info = MediaCodec.BufferInfo()
        var track = -1; var written = 0
        fun drain(end: Boolean) {
            while (true) {
                val idx = codec.dequeueOutputBuffer(info, if (end) 10_000 else 0)
                when {
                    idx == MediaCodec.INFO_TRY_AGAIN_LATER -> if (!end) return
                    idx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> { track = muxer.addTrack(codec.outputFormat); muxer.start() }
                    idx >= 0 -> {
                        val buf = codec.getOutputBuffer(idx)!!
                        if (info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG != 0) info.size = 0
                        if (info.size > 0 && track >= 0) {
                            info.presentationTimeUs = written * 1_000_000L / fps; written++
                            buf.position(info.offset); buf.limit(info.offset + info.size); muxer.writeSampleData(track, buf, info)
                        }
                        codec.releaseOutputBuffer(idx, false)
                        if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) return
                    }
                }
            }
        }
        try {
            for (f in 0 until total) {
                ensureActive()
                val c: Canvas = surface.lockHardwareCanvas()
                try { renderer.draw(c, w, h, f / fps.toFloat()) } finally { surface.unlockCanvasAndPost(c) }
                drain(false)
                if (f % 10 == 0) onProgress(f / total.toFloat())
            }
            codec.signalEndOfInputStream(); drain(true)
        } finally {
            runCatching { codec.stop() }; codec.release(); surface.release()
            runCatching { if (track >= 0) muxer.stop() }; muxer.release()
        }
        // Poster: the frame at 1.2 s (text in, product framed)
        val pb = Bitmap.createBitmap(w / 2, h / 2, Bitmap.Config.ARGB_8888)
        Canvas(pb).apply { scale(0.5f, 0.5f); renderer.draw(this, w, h, 1.2f.coerceAtMost(design.totalSeconds - 0.1f)) }
        FileOutputStream(poster).use { pb.compress(Bitmap.CompressFormat.JPEG, 88, it) }
        onProgress(1f)
        Result(video, poster, w, h, design.totalSeconds)
    }
}
