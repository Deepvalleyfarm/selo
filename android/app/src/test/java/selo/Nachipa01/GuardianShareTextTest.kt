package selo.Nachipa01

import org.junit.Assert.assertEquals
import org.junit.Test
import selo.Nachipa01.data.model.guardianShareText

class GuardianShareTextTest {
    @Test fun sharesTheMapsLinkFirstThenTheLivePage() {
        assertEquals("My location: https://maps.google.com/?q=-15.420000,28.290000\nLive updates on SeloNaChipa: https://x/s/abc",
            guardianShareText("https://maps.google.com/?q=-15.420000,28.290000", "https://x/s/abc"))
    }
    @Test fun withoutAPositionSharesTheLivePage() {
        assertEquals("My live location on SeloNaChipa: https://x/s/abc", guardianShareText("", "https://x/s/abc"))
    }
}
