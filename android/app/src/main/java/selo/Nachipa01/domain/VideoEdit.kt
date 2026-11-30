package selo.Nachipa01.domain

/**
 * Pure rules for the Phase 2 listing video studio: countdown timer, auto-stop, per-clip speed,
 * trimming and mixing up to [MAX_CLIPS] clips into one advert. No Android types, so it is unit tested.
 */
object VideoEdit {
    const val MAX_CLIPS = 10
    /** Shortest piece of a clip the trim handles allow. */
    const val MIN_CLIP_MS = 500L
    val COUNTDOWNS = listOf(0, 3, 5, 10, 15, 30, 60)
    val AUTO_STOPS = listOf(0, 15, 30, 60)
    val SPEEDS = listOf(0.3f, 0.5f, 1f, 1.5f, 2f, 3f)
    /** Slow motion below this speed sounds broken, so the clip's audio is dropped. */
    const val MUTE_BELOW = 0.5f
    const val OUT_WIDTH = 1080
    const val OUT_HEIGHT = 1920

    fun countdownOrDefault(sec: Int?): Int = sec?.takeIf { it in COUNTDOWNS } ?: 0
    fun autoStopOrDefault(sec: Int?): Int = sec?.takeIf { it in AUTO_STOPS } ?: 0

    /** Beep on each of the last three seconds of the countdown (3, 2, 1). */
    fun beepAt(secondsLeft: Int): Boolean = secondsLeft in 1..3

    fun clampSpeed(s: Float): Float = SPEEDS.minBy { kotlin.math.abs(it - s) }
    fun muted(speed: Float): Boolean = speed < MUTE_BELOW

    /** Where a recording must stop: the earliest of the auto-stop and the platform maximum, minus what is already recorded. */
    fun stopAfterMs(autoStopSec: Int, maxSec: Int, alreadyMs: Long): Long {
        val cap = if (autoStopSec > 0) minOf(autoStopSec, maxSec) else maxSec
        return (cap * 1000L - alreadyMs).coerceAtLeast(0)
    }

    data class Clip(
        val uri: String,
        val sourceMs: Long,
        val startMs: Long = 0,
        val endMs: Long = sourceMs,
        val speed: Float = 1f,
        /** Recorded on the front camera (the preview was mirrored; the file is not). */
        val front: Boolean = false,
    ) {
        val keptMs: Long get() = (endMs - startMs).coerceAtLeast(0)
        /** Length in the finished advert after the speed change. */
        val outMs: Long get() = (keptMs / speed).toLong()
        val muted: Boolean get() = muted(speed)
    }

    fun totalMs(clips: List<Clip>): Long = clips.sumOf { it.outMs }
    fun canAdd(clips: List<Clip>): Boolean = clips.size < MAX_CLIPS

    /** Adds clips until the limit; the rest are ignored. */
    fun add(clips: List<Clip>, more: List<Clip>): List<Clip> = (clips + more).take(MAX_CLIPS)

    fun move(clips: List<Clip>, from: Int, to: Int): List<Clip> {
        if (from !in clips.indices || to !in clips.indices || from == to) return clips
        return clips.toMutableList().apply { add(to, removeAt(from)) }
    }

    fun remove(clips: List<Clip>, i: Int): List<Clip> = clips.filterIndexed { j, _ -> j != i }

    /** Keeps the trim inside the clip and at least [MIN_CLIP_MS] long. */
    fun trim(c: Clip, startMs: Long, endMs: Long): Clip {
        val min = minOf(MIN_CLIP_MS, c.sourceMs)
        val s = startMs.coerceIn(0, (c.sourceMs - min).coerceAtLeast(0))
        val e = endMs.coerceIn(s + min, c.sourceMs)
        return c.copy(startMs = s, endMs = e)
    }

    fun setSpeed(c: Clip, s: Float): Clip = c.copy(speed = clampSpeed(s))

    /** Why the advert cannot be exported yet, or null when it can. */
    fun problem(clips: List<Clip>, minSec: Int, maxSec: Int): String? {
        if (clips.isEmpty()) return "Record or add at least one clip."
        val t = totalMs(clips)
        if (t < minSec * 1000L) return "Your advert is ${fmt(t)}. It needs at least ${minSec}s — add a clip or slow one down."
        if (t > maxSec * 1000L) return "Your advert is ${fmt(t)}. Keep it to ${maxSec}s — trim a clip or speed one up."
        return null
    }

    /** "12.4s" style label. */
    fun fmt(ms: Long): String = "${ms / 1000}.${(ms % 1000) / 100}s"
}
