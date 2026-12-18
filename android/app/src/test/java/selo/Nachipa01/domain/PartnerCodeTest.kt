package selo.Nachipa01.domain

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PartnerCodeTest {
    @Test fun recognisesPartnerCodesAndTheirFieldAgentSubCodes() {
        assertTrue(PartnerCode.isPartnerCode("PZM7KQ3XD"))
        assertTrue(PartnerCode.isPartnerCode("pzm-7kq3xd-a4"))
        assertFalse(PartnerCode.isPartnerCode("SNMW4K7P")) // Growth Network invitation
        assertFalse(PartnerCode.isPartnerCode("PZM0OI1L2")) // look-alike characters are never issued
        assertEquals("PZM-7KQ3XD", PartnerCode.format("pzm7kq3xd"))
        assertEquals("PZM-7KQ3XD-A4", PartnerCode.format("PZM7KQ3XDA4"))
    }
    @Test fun partnerLinksAreReadLikeInvitationLinks() {
        assertEquals("PZM7KQ3XD", GrowthAttribution.codeFromUrl("https://mabala-f2d65.web.app/p/PZM7KQ3XD"))
        assertEquals("SNAB2C3D", GrowthAttribution.codeFromUrl("https://mabala-f2d65.web.app/g/SNAB2C3D"))
        assertEquals(null, GrowthAttribution.codeFromUrl("https://mabala-f2d65.web.app/x/PZM7KQ3XD"))
        val (c, t) = GrowthAttribution.fromReferrer("gref=p_abcdefghijklmnop&gcode=PZM7KQ3XD")
        assertEquals("PZM7KQ3XD", c); assertEquals("p_abcdefghijklmnop", t)
    }
}
