package selo.Nachipa01.domain

/** A country the phone field can dial. callingCode is digits only ("265"). */
data class DialCountry(val code: String, val name: String, val callingCode: String, val nationalLengths: List<Int>, val example: String = "")

/**
 * Countries SeloNaChipa may operate in (mirrors functions/src/phone.ts). Which of them are open for sign-up comes from
 * the server (public_signupCountries); the server also does the full number check. Zambia stays the default.
 */
object Dialing {
    val ZAMBIA = DialCountry("ZM", "Zambia", "260", listOf(9), "97 123 4567")
    val KNOWN = listOf(
        ZAMBIA,
        DialCountry("MW", "Malawi", "265", listOf(9)), DialCountry("BW", "Botswana", "267", listOf(8)),
        DialCountry("ZW", "Zimbabwe", "263", listOf(9)), DialCountry("NA", "Namibia", "264", listOf(9)),
        DialCountry("MZ", "Mozambique", "258", listOf(9)), DialCountry("TZ", "Tanzania", "255", listOf(9)),
        DialCountry("ZA", "South Africa", "27", listOf(9)), DialCountry("KE", "Kenya", "254", listOf(9)),
        DialCountry("UG", "Uganda", "256", listOf(9)), DialCountry("AO", "Angola", "244", listOf(9)),
        DialCountry("NG", "Nigeria", "234", listOf(10)),
    )

    /** The country of a stored value ("+265…"); anything else (local forms, empty) is Zambia. */
    fun of(value: String): DialCountry {
        val t = value.trim()
        if (!t.startsWith("+") && !t.startsWith("00")) return ZAMBIA
        val d = t.filter(Char::isDigit).removePrefix("00")
        return KNOWN.filter { d.startsWith(it.callingCode) }.maxByOrNull { it.callingCode.length } ?: ZAMBIA
    }

    /**
     * Sign-up is only for countries activated in the back office: Zambia, plus those the server's list
     * (public_signupCountries: pilot or active, sign-up on) returned. Null when [msisdn] may sign up.
     */
    fun signupProblem(msisdn: String?, open: List<DialCountry>): String? {
        if (msisdn == null) return null
        val c = of(msisdn)
        return if (c.code == ZAMBIA.code || open.any { it.code == c.code }) null else "SeloNaChipa isn't open for sign-up in ${c.name} yet."
    }

    /** "+265 99 123 4567", "00265…", "265991234567" → "+265991234567" for a launch country (not Zambia); null otherwise. */
    fun international(raw: String): String? {
        val t = raw.trim()
        val d = t.filter(Char::isDigit).let { if (it.startsWith("00")) it.drop(2) else it }
        if (!(t.startsWith("+") || raw.filter(Char::isDigit).startsWith("00") || d.length >= 11)) return null
        val c = KNOWN.filter { it.code != "ZM" && d.startsWith(it.callingCode) }.maxByOrNull { it.callingCode.length } ?: return null
        val national = d.drop(c.callingCode.length).removePrefix("0")
        return if (national.length in c.nationalLengths) "+${c.callingCode}$national" else null
    }

    /**
     * A number typed by someone in country [cc]: their local form ("0712 345 678") or international. Zambia keeps the
     * Airtel/MTN/Zamtel check. Null unless the number belongs to [cc] (parcels and payments stay in one country).
     */
    fun localNumber(raw: String, cc: String): String? {
        if (cc == "ZM") return Validation.normaliseMsisdn(raw)?.takeIf { it.startsWith("+260") }
        val c = KNOWN.firstOrNull { it.code == cc } ?: return null
        val t = raw.trim()
        val intl = international(t) ?: run {
            val d = t.filter(Char::isDigit).removePrefix("0")
            if (d.length in c.nationalLengths) "+${c.callingCode}$d" else null
        }
        return intl?.takeIf { of(it).code == cc }
    }
}
