package selo.Nachipa01.ui.components

import org.junit.Assert.assertEquals
import org.junit.Test

class SellerDistanceTest {
    @Test fun distanceBetweenLusakaPoints() {
        // Cairo Road (-15.4167, 28.2833) to Kabulonga (-15.4100, 28.3400): about 6.1 km
        assertEquals(6.1, kmBetween(-15.4167, 28.2833, -15.41, 28.34), 0.2)
        assertEquals("under 1 km from you", distanceText(0.4))
        assertEquals("2.3 km from you", distanceText(2.34))
        assertEquals("15 km from you", distanceText(14.6))
    }
}
