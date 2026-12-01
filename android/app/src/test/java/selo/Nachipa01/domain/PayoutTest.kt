package selo.Nachipa01.domain

import org.junit.Assert.*
import org.junit.Test

class PayoutTest {
    private val reg = "+260971234567"

    @Test fun registeredNumberIsTheDefaultOnItsOwnNetwork() {
        assertEquals(reg, Payout.walletNumber(Payout.REGISTERED, reg, ""))
        assertEquals("Airtel Money", Payout.networkFor(reg))
        assertEquals("MTN MoMo", Payout.networkFor("0961234567"))
        assertEquals("0971 234 567", Payout.display(reg))
    }

    @Test fun mustLookUpAndConfirm() {
        assertTrue(Payout.problem(Payout.REGISTERED, reg, "", "", "Airtel Money", null, false)!!.contains("Wait"))
        assertTrue(Payout.problem(Payout.REGISTERED, reg, "", "", "Airtel Money", "found", false)!!.contains("Confirm"))
        assertNull(Payout.problem(Payout.REGISTERED, reg, "", "", "Airtel Money", "found", true))
        assertNotNull(Payout.problem(Payout.REGISTERED, null, "", "", "Airtel Money", "X", true))
    }

    @Test fun aFailedLookupNeverBlocksSignUp() {
        for (st in listOf("unavailable", "not_found", "failed")) {
            assertTrue(Payout.problem(Payout.REGISTERED, reg, "", "", "Airtel Money", st, false)!!.contains("Confirm"))
            assertNull(Payout.problem(Payout.REGISTERED, reg, "", "", "Airtel Money", st, true))
        }
        assertTrue(Payout.Lookup("A B", "found", null).found); assertFalse(Payout.Lookup(null, "unavailable", "x").found)
    }

    @Test fun anotherNumberMustMatchItsConfirmationAndProvider() {
        assertEquals("+260961112223", Payout.walletNumber(Payout.OTHER, reg, "0961 112 223"))
        assertTrue(Payout.problem(Payout.OTHER, reg, "0961112223", "0961112224", "MTN MoMo", "X", true)!!.contains("don't match"))
        assertTrue(Payout.problem(Payout.OTHER, reg, "0961112223", "0961112223", "Airtel Money", "X", true)!!.contains("Choose MTN MoMo"))
        assertNull(Payout.problem(Payout.OTHER, reg, "0961112223", "0961112223", "MTN MoMo", "X", true))
        assertNotNull(Payout.problem(Payout.OTHER, reg, "123", "123", "MTN MoMo", "X", true))
    }
}
