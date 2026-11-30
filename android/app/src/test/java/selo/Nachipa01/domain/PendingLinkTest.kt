package selo.Nachipa01.domain

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** WhatsApp "Buy now" links: App Link, intent link from the web page, and the Play install referrer. */
class PendingLinkTest {
    @Test fun appLinkWithBuyAndShare() {
        val p = PendingLink.fromUrl("https://mabala-f2d65.web.app/l/L123?buy=1&s=abcDEF123", now = 5)!!
        assertEquals(PendingLink("L123", "abcDEF123", true, 5), p)
    }
    @Test fun customSchemeFromIntentLink() {
        assertEquals(PendingLink("L9", "zzzzzz", true, 1), PendingLink.fromUrl("selonachipa://listing/L9?buy=1&s=zzzzzz", now = 1))
    }
    @Test fun plainShareLinkOpensTheListingOnly() {
        val p = PendingLink.fromUrl("https://mabala-f2d65.web.app/l/L1", now = 1)!!
        assertFalse(p.buy); assertNull(p.shareId)
    }
    @Test fun installReferrerResumesCheckout() {
        assertEquals(PendingLink("L1", "abcDEF123", true, 7), PendingLink.fromReferrer("listing=L1&s=abcDEF123&buy=1", now = 7))
        assertNull(PendingLink.fromReferrer("utm_source=google-play&utm_medium=organic"))
    }
    @Test fun rejectsOtherLinksAndBadIds() {
        assertNull(PendingLink.fromUrl("https://mabala-f2d65.web.app/t/token"))
        assertNull(PendingLink.fromUrl("https://mabala-f2d65.web.app/l/../../etc"))
        assertNull(PendingLink.fromUrl("not a url"))
        assertNull(PendingLink.fromUrl("https://mabala-f2d65.web.app/l/L1?s=<script>")?.shareId)
    }
    @Test fun savedAcrossRestartsForADay() {
        val p = PendingLink("L1", "abcDEF123", true, 1_000)
        assertEquals(p, PendingLink.decode(p.encode()))
        assertTrue(p.fresh(now = 1_000 + PendingLink.MAX_AGE_MS - 1))
        assertFalse(p.fresh(now = 1_000 + PendingLink.MAX_AGE_MS + 1))
        assertNull(PendingLink.decode("garbage"))
    }
}
