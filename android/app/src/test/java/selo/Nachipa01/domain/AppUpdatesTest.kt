package selo.Nachipa01.domain

import org.junit.Assert.*
import org.junit.Test

class AppUpdatesTest {
    private fun policy(vararg p: Pair<String, Any?>) = UpdatePolicy.from(mapOf(*p))

    @Test fun missingOrBrokenSettingsNeverBlock() {
        assertFalse(UpdatePolicy.from(null).blocks(1))
        assertFalse(policy().blocks(1))
        assertFalse(policy("minVersionCode" to 200L).blocks(103)) // no latestVersionCode
        for (bad in listOf("200", -5L, 0L, 150.5, Double.NaN, Double.POSITIVE_INFINITY, true, Long.MAX_VALUE, listOf(200L), null))
            assertFalse("min=$bad", policy("minVersionCode" to bad, "latestVersionCode" to 300L).blocks(103))
        assertFalse(policy("minVersionCode" to 200L, "latestVersionCode" to "300").blocks(103))
    }

    @Test fun aMinimumNobodyCanDownloadIsIgnored() {
        assertFalse(policy("minVersionCode" to 1010L, "latestVersionCode" to 1005L).blocks(103))
    }

    @Test fun blocksOnlyOlderVersions() {
        val p = policy("minVersionCode" to 1005L, "latestVersionCode" to 1010L, "message" to "  Please update.  ")
        assertTrue(p.blocks(103)); assertTrue(p.blocks(1004)); assertFalse(p.blocks(1005)); assertFalse(p.blocks(1010))
        assertEquals("Please update.", p.message)
        assertFalse("unknown installed version", p.blocks(0))
        assertTrue(policy("minVersionCode" to 1005.0, "latestVersionCode" to 1010.0).blocks(103)) // Console numbers can arrive as doubles
    }

    private val update = PlayUpdate(available = true, versionCode = 1010, priority = 0, flexibleAllowed = true, immediateAllowed = true)
    private fun mode(p: PlayUpdate = update, policy: UpdatePolicy = UpdatePolicy.NONE, asked: Int = 0, askedAt: Long = 0, now: Long = 1_000_000_000_000) =
        AppUpdates.mode(1000, p, policy, asked, askedAt, now)

    @Test fun normalReleasesAreFlexibleAndCriticalOnesImmediate() {
        assertEquals(PlayUpdateMode.FLEXIBLE, mode())
        assertEquals(PlayUpdateMode.IMMEDIATE, mode(update.copy(priority = 5)))
        assertEquals(PlayUpdateMode.IMMEDIATE, mode(policy = UpdatePolicy(immediateBelow = 1010)))
        assertEquals(PlayUpdateMode.IMMEDIATE, mode(policy = UpdatePolicy(minVersionCode = 1010)))
        assertEquals(PlayUpdateMode.FLEXIBLE, mode(update.copy(priority = 5, immediateAllowed = false)))
    }

    @Test fun nothingToOffer() {
        assertEquals(PlayUpdateMode.NONE, mode(update.copy(available = false)))
        assertEquals(PlayUpdateMode.NONE, mode(update.copy(versionCode = 1000)))
        assertEquals(PlayUpdateMode.NONE, mode(update.copy(flexibleAllowed = false)))
    }

    @Test fun notNowIsRespectedForThatVersion() {
        val now = 1_000_000_000_000
        assertEquals(PlayUpdateMode.NONE, mode(asked = 1010, askedAt = now - 1000, now = now))
        assertEquals(PlayUpdateMode.FLEXIBLE, mode(asked = 1010, askedAt = now - AppUpdates.ASK_AGAIN_MS, now = now))
        assertEquals(PlayUpdateMode.FLEXIBLE, mode(asked = 1009, askedAt = now - 1000, now = now))
        assertEquals(PlayUpdateMode.IMMEDIATE, mode(update.copy(priority = 4), asked = 1010, askedAt = now - 1000, now = now))
    }
}
