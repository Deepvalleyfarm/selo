package selo.Nachipa01.domain

import org.junit.Assert.*
import org.junit.Test
import selo.Nachipa01.ui.components.MsisdnInput

/** Sign-up outside Zambia: numbers from the launch countries (mirrors functions/src/phone.ts; the server checks fully). */
class InternationalNumbersTest {
    private val mw = Dialing.KNOWN.first { it.code == "MW" }
    private val bw = Dialing.KNOWN.first { it.code == "BW" }

    @Test fun launchCountryNumbersInInternationalForm() {
        assertEquals("+265991234567", Validation.normaliseMsisdn("+265 99 123 4567"))
        assertEquals("+265991234567", Validation.normaliseMsisdn("00265991234567"))
        assertEquals("+26771234567", Validation.normaliseMsisdn("+267 71 234 567"))
        assertEquals("+2348031234567", Validation.normaliseMsisdn("+234 803 123 4567"))
        assertEquals("+27821234567", Validation.normaliseMsisdn("+27 082 123 4567"))   // a typed trunk 0 is dropped
        assertNull(Validation.normaliseMsisdn("+26599123456"))                          // too short
        assertNull(Validation.normaliseMsisdn("+44 7700 900123"))                       // not a launch country
    }

    @Test fun zambiaIsUnchanged() {
        assertEquals("+260977001001", Validation.normaliseMsisdn("0977001001"))
        assertEquals("+260977001001", Validation.normaliseMsisdn("+260 977 001 001"))
        assertNull(Validation.normaliseMsisdn("0991234567"))                            // local forms always mean Zambia
        assertEquals("ZM", Dialing.of("0977001001").code)
        assertEquals("ZM", Dialing.of("").code)
    }

    @Test fun phoneFieldWithAnotherCountrySelected() {
        assertEquals("991234567", MsisdnInput.national("0991234567", mw))
        assertEquals("991234567", MsisdnInput.national("+265991234567"))
        assertEquals("+265991234567", MsisdnInput.full("991234567", mw))
        assertEquals("71234567", MsisdnInput.national("71234567999", bw))              // Botswana: 8 digits
        assertEquals("MW", Dialing.of("+265991234567").code)
        assertNull(MsisdnInput.problem("+265991234567"))
        assertNull(MsisdnInput.problem("+26599"))                                       // not complete yet
        assertEquals("+260977123456", MsisdnInput.full("977123456"))                     // default stays Zambia
    }

    @Test fun payoutWalletsOutsideZambia() {
        assertEquals("Mobile money", Payout.networkFor("+265991234567"))
        assertEquals("Airtel Money", Payout.networkFor("+260977001001"))
        assertNotNull(Payout.problem(Payout.OTHER, "+265991234567", "+260977001001", "+260977001001", "Airtel Money", "found", true))
        assertNull(Payout.problem(Payout.REGISTERED, "+265991234567", "", "", "Mobile money", "unavailable", true))
        assertEquals("+26599 ••• ••67", Validation.maskMsisdn("+265991234567"))
    }

    @Test fun onlyActivatedCountriesCanSignUp() {
        val mw = DialCountry("MW", "Malawi", "265", listOf(9))
        // nothing activated: Zambia only
        assertNull(Dialing.signupProblem("+260971234567", listOf(Dialing.ZAMBIA)))
        assertEquals("SeloNaChipa isn't open for sign-up in Malawi yet.", Dialing.signupProblem("+265991234567", listOf(Dialing.ZAMBIA)))
        assertEquals("SeloNaChipa isn't open for sign-up in Kenya yet.", Dialing.signupProblem("+254712345678", listOf(Dialing.ZAMBIA, mw)))
        // Malawi activated in the back office
        assertNull(Dialing.signupProblem("+265991234567", listOf(Dialing.ZAMBIA, mw)))
    }

    @Test fun moneyInTheAccountsCurrency() {
        assertEquals("K 1,234.50", Fees.format(123_450, "ZMW"))
        assertEquals("KES 1,234.50", Fees.format(123_450, "KES"))
        assertEquals("UGX 5,000", Fees.format(5_000, "UGX"))
        assertEquals(5_000L, Fees.toMinor(5000.0, "UGX"))
        assertEquals(15_050L, Fees.toMinor(150.5, "KES"))
        val before = Fees.currency
        try { Fees.currency = "MWK"; assertEquals("MWK 12.00", Fees.formatK(1_200)) } finally { Fees.currency = before }
        assertEquals("K 12.00", Fees.formatK(1_200))
    }

    @Test fun dashboardsShowTheAccountsCurrency() {
        assertEquals("ZMW 1,234.50", Fees.withCode(123_450, "ZMW"))
        assertEquals("UGX 5,000", Fees.withCode(5_000, "UGX"))
        assertEquals("1234.50", Fees.plain(123_450, "KES", grouping = false))
        assertEquals("5000", Fees.plain(5_000, "UGX", grouping = false))
    }
}
