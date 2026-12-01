package selo.Nachipa01.domain

import org.junit.Assert.*
import org.junit.Test
import selo.Nachipa01.domain.StudioEffects.Badge
import selo.Nachipa01.domain.StudioEffects.Overlays

class StudioEffectsTest {
    @Test fun presetLibraryIsAboutTwenty() {
        val n = StudioEffects.LOOKS.size - 1 + StudioEffects.Transition.entries.size - 1 + Badge.entries.size - 1 + StudioEffects.STICKERS.size
        assertTrue("got $n presets", n in 18..30)
        assertEquals(12, StudioEffects.SCENES.size)
        assertEquals(StudioEffects.ALL_BACKGROUNDS.size, StudioEffects.ALL_BACKGROUNDS.map { it.id }.toSet().size)
        assertEquals("none", StudioEffects.look("nope").id)
    }

    @Test fun transitionsRampFromTheClipStart() {
        assertEquals(0f, StudioEffects.fadeIn(0), 0f); assertEquals(1f, StudioEffects.fadeIn(StudioEffects.FADE_MS), 0f)
        assertEquals(StudioEffects.ZOOM_FROM, StudioEffects.zoomIn(0), 1e-4f)
        assertEquals(1f, StudioEffects.zoomIn(StudioEffects.ZOOM_MS * 2), 1e-4f)
        assertTrue(StudioEffects.zoomIn(100) > StudioEffects.zoomIn(300))
    }

    @Test fun overlaysPopInOnTheirBeatThenBounceGently() {
        assertEquals(0f, StudioEffects.popScale(1_999, StudioEffects.PRICE_AT_MS), 0f)
        assertEquals(0f, StudioEffects.popAlpha(1_999, StudioEffects.PRICE_AT_MS), 0f)
        assertEquals(0f, StudioEffects.popScale(2_000, 2_000), 1e-4f)
        val overshoot = (0..StudioEffects.POP_MS.toInt() step 10).maxOf { StudioEffects.popScale(2_000L + it, 2_000) }
        assertTrue("overshoots then settles, got $overshoot", overshoot in 1.02f..1.2f)
        (0..5000 step 50).forEach { assertEquals(1f, StudioEffects.popScale(2_400L + it, 2_000), .05f) }
    }

    @Test fun badgeAndPriceText() {
        assertEquals("25% OFF", StudioEffects.badgeText(Badge.PERCENT_OFF, 25))
        assertNull(StudioEffects.badgeText(Badge.PERCENT_OFF, 0))
        assertEquals("BUY 1 GET 1", StudioEffects.badgeText(Badge.BOGO, 0))
        assertEquals("K 250", StudioEffects.priceText("250"))
        assertEquals("K 250", StudioEffects.priceText("k250.00"))
        assertEquals("K 1250.50", StudioEffects.priceText("K 1,250.5"))
        assertNull(StudioEffects.priceText("abc")); assertNull(StudioEffects.priceText("0")); assertNull(StudioEffects.priceText(""))
        assertTrue(Overlays().isEmpty); assertTrue(Overlays(badge = Badge.PERCENT_OFF).isEmpty); assertFalse(Overlays(stickers = listOf("🔥")).isEmpty)
    }

    @Test fun maskCoverageGate() {
        assertFalse(StudioEffects.maskUsable(.02f)); assertTrue(StudioEffects.maskUsable(.4f)); assertFalse(StudioEffects.maskUsable(.97f))
    }

    @Test fun metaForTheServer() {
        val clips = listOf(VideoEdit.Clip("a", 10_000, speed = 2f), VideoEdit.Clip("b", 4_000))
        val m = StudioEffects.meta(clips, StudioEffects.look("vivid"), StudioEffects.Transition.FADE,
            Overlays(price = "K 250", badge = Badge.NEW, sellerName = "Mwila", stickers = listOf("🔥", "⭐")), StudioEffects.background("red"))
        assertEquals(2, m["clips"]); assertEquals(9_000L, m["totalMs"]); assertEquals(listOf(2.0, 1.0), m["speeds"])
        assertEquals("vivid", m["look"]); assertEquals("fade", m["transition"])
        assertEquals(listOf("price", "badge:new", "seller", "sticker", "sticker"), m["overlays"])
        assertEquals(mapOf("kind" to "color", "id" to "red", "hex" to "C8102E"), m["background"])
        assertEquals("scene", (StudioEffects.meta(emptyList(), StudioEffects.LOOKS.first(), StudioEffects.Transition.NONE, Overlays(), StudioEffects.background("ocean"))["background"] as Map<*, *>)["kind"])
    }
}
