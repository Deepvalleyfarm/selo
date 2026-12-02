package selo.Nachipa01.domain

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import selo.Nachipa01.data.model.Listing
import selo.Nachipa01.data.repo.DemoBackend
import selo.Nachipa01.ui.AppState

/** Listings without a counted quantity must be buyable; a counted quantity of 0 is sold out. */
class StockTest {
    private val app = AppState(DemoBackend())
    private fun l(stock: Int, tracked: Boolean, status: String = "live") = Listing("L1", "s1", "Shop", "Maize", "", 5000, "Food", "Lusaka", stock = stock, stockTracked = tracked, status = status)

    @Test fun untrackedListingIsBuyable() {
        assertTrue(app.inStock(l(99, tracked = false)))
        assertNull(app.addToCart(l(99, tracked = false)))
        assertEquals(1, app.cartCount)
    }
    @Test fun countedQuantity() {
        assertTrue(app.inStock(l(3, tracked = true)))
        assertFalse(app.inStock(l(0, tracked = true)))
        assertFalse(app.inStock(l(5, tracked = true, status = "paused")))
    }
}
