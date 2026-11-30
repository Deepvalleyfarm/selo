package selo.Nachipa01.domain

import org.junit.Assert.*
import org.junit.Test
import selo.Nachipa01.domain.VideoEdit.Clip

class VideoEditTest {
    private fun clip(ms: Long, speed: Float = 1f) = Clip("file:///c$ms.mp4", ms, speed = speed)

    @Test fun countdownAndAutoStopFallBackToOff() {
        assertEquals(10, VideoEdit.countdownOrDefault(10))
        assertEquals(0, VideoEdit.countdownOrDefault(7))
        assertEquals(0, VideoEdit.countdownOrDefault(null))
        assertEquals(30, VideoEdit.autoStopOrDefault(30))
        assertEquals(0, VideoEdit.autoStopOrDefault(45))
    }

    @Test fun beepsOnlyOnLastThreeSeconds() {
        assertEquals(listOf(3, 2, 1), (10 downTo 0).filter(VideoEdit::beepAt))
    }

    @Test fun stopAfterUsesEarlierLimitAndRecordedTime() {
        assertEquals(15_000, VideoEdit.stopAfterMs(15, 60, 0))
        assertEquals(60_000, VideoEdit.stopAfterMs(0, 60, 0))
        assertEquals(45_000, VideoEdit.stopAfterMs(60, 45, 0))
        assertEquals(5_000, VideoEdit.stopAfterMs(30, 60, 25_000))
        assertEquals(0, VideoEdit.stopAfterMs(15, 60, 20_000))
    }

    @Test fun speedSnapsToAllowedStepsAndMutesSlowMotion() {
        assertEquals(0.3f, VideoEdit.clampSpeed(0.1f))
        assertEquals(3f, VideoEdit.clampSpeed(9f))
        assertEquals(1.5f, VideoEdit.clampSpeed(1.4f))
        assertTrue(clip(1000, 0.3f).muted)
        assertFalse(clip(1000, 0.5f).muted)
    }

    @Test fun outputLengthFollowsTrimAndSpeed() {
        val c = VideoEdit.trim(clip(10_000), 2_000, 8_000)
        assertEquals(6_000, c.keptMs)
        assertEquals(3_000, VideoEdit.setSpeed(c, 2f).outMs)
        assertEquals(12_000, VideoEdit.setSpeed(c, 0.5f).outMs)
        assertEquals(23_000, VideoEdit.totalMs(listOf(clip(10_000, 0.5f), clip(9_000, 3f), clip(0))))
    }

    @Test fun trimStaysInsideClipAndKeepsMinimum() {
        val c = clip(5_000)
        assertEquals(Clip(c.uri, 5_000, 0, 5_000), VideoEdit.trim(c, -100, 9_000))
        val tight = VideoEdit.trim(c, 3_000, 3_100)
        assertEquals(3_000, tight.startMs); assertEquals(3_500, tight.endMs)
        val end = VideoEdit.trim(c, 4_900, 5_000)
        assertEquals(4_500, end.startMs); assertEquals(5_000, end.endMs)
    }

    @Test fun clipLimitReorderAndRemove() {
        val ten = (1..10).map { clip(it * 1000L) }
        assertFalse(VideoEdit.canAdd(ten))
        assertEquals(10, VideoEdit.add(ten.take(8), listOf(clip(1), clip(2), clip(3))).size)
        val moved = VideoEdit.move(ten, 0, 2)
        assertEquals(listOf(2000L, 3000L, 1000L), moved.take(3).map { it.sourceMs })
        assertSame(ten, VideoEdit.move(ten, 0, 10))
        assertEquals(9, VideoEdit.remove(ten, 3).size)
    }

    @Test fun problemExplainsLengthLimits() {
        assertNotNull(VideoEdit.problem(emptyList(), 15, 60))
        assertTrue(VideoEdit.problem(listOf(clip(10_000)), 15, 60)!!.contains("at least 15s"))
        assertNull(VideoEdit.problem(listOf(clip(10_000, 0.5f)), 15, 60))
        assertTrue(VideoEdit.problem(listOf(clip(40_000), clip(30_000)), 15, 60)!!.contains("Keep it to 60s"))
        assertEquals("12.4s", VideoEdit.fmt(12_456))
    }
}
