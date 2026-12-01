package selo.Nachipa01.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import selo.Nachipa01.data.repo.MediaPrep

class MediaPrepTest {
    @Test fun dropsBlurryFramesAndKeepsOrder() {
        val scores = listOf(100.0, 5.0, 120.0, 90.0, 2.0, 110.0)
        val keep = MediaPrep.pickFrames(scores, 8)
        assertEquals(listOf(0, 2, 3, 5), keep)
    }
    @Test fun spreadsAcrossTheClipWhenThereAreMany() {
        val keep = MediaPrep.pickFrames(List(16) { 50.0 + it }, 8)
        assertEquals(8, keep.size); assertEquals(0, keep.first()); assertEquals(15, keep.last())
        assertTrue(keep.zipWithNext().all { (a, b) -> b > a })
    }
    @Test fun allBlurryStillReturnsFrames() {
        assertFalse(MediaPrep.pickFrames(listOf(0.0, 0.0, 0.0)).isEmpty())
        assertTrue(MediaPrep.pickFrames(emptyList()).isEmpty())
    }
}
