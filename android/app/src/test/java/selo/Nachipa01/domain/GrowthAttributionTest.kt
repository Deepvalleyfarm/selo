package selo.Nachipa01.domain

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** Growth Network invitations: App Link codes and the Play install referrer (gref token + gcode). */
class GrowthAttributionTest {
    @Test fun codeFromInvitationLink() {
        assertEquals("SNABC234", GrowthAttribution.codeFromUrl("https://mabala-f2d65.web.app/g/snabc234"))
        assertNull(GrowthAttribution.codeFromUrl("https://mabala-f2d65.web.app/l/L123"))
        assertNull(GrowthAttribution.codeFromUrl("https://mabala-f2d65.web.app/g/<script>"))
    }
    @Test fun referrerCarriesTokenAndCode() {
        assertEquals("SNABC234" to "tok_ABCDEFGHIJK12", GrowthAttribution.fromReferrer("gref=tok_ABCDEFGHIJK12&gcode=SNABC234"))
        assertEquals(null to null, GrowthAttribution.fromReferrer("listing=L1&buy=1"))
    }
    @Test fun setKeepsValidValuesOnly() {
        GrowthAttribution.clear()
        GrowthAttribution.set("bad code!", "x")
        assertNull(GrowthAttribution.code); assertNull(GrowthAttribution.token)
        GrowthAttribution.set("snzz9999", null)
        assertEquals("SNZZ9999", GrowthAttribution.code)
        GrowthAttribution.clear()
    }
}
