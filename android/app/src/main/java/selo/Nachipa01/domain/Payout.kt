package selo.Nachipa01.domain

/**
 * Where a seller, agent or rider is paid. Sign-up defaults to the registered (OTP-verified) number on its own
 * network; the person may switch to another number and provider, and must confirm the payout number either way.
 */
object Payout {
    const val REGISTERED = "registered"
    const val OTHER = "other"
    /** Network names as shown on the wallet page. */
    val NETWORKS = listOf("Airtel Money" to Operator.AIRTEL, "MTN MoMo" to Operator.MTN, "Zamtel Kwacha" to Operator.ZAMTEL)
    fun networkName(op: Operator?): String? = NETWORKS.firstOrNull { it.second == op }?.first
    /** Zambia: the operator from the prefix. Other countries: "Mobile money" (the country's gateway handles the network). */
    fun networkFor(number: String): String? =
        if (Dialing.of(number).code != "ZM") (if (Validation.normaliseMsisdn(number) != null) "Mobile money" else null) else networkName(Operator.detect(number))

    /** "+260971234567" → "0971 234 567", shown in full so the person can check every digit. */
    fun display(e164: String?): String {
        val n = e164?.removePrefix("+260") ?: return ""
        return if (n.length == 9 && n.all(Char::isDigit)) "0${n.take(3)} ${n.substring(3, 6)} ${n.takeLast(3)}" else e164
    }

    /** The number money goes to for the chosen mode. */
    fun walletNumber(mode: String, registered: String?, other: String): String? =
        if (mode == OTHER) Validation.normaliseMsisdn(other) else registered

    /** Result of the Lipila name lookup. status: found | not_found | unavailable (couldn't check) | failed (app couldn't reach us). */
    data class Lookup(val name: String?, val status: String, val message: String?) {
        val found: Boolean get() = status == "found" && !name.isNullOrBlank()
    }
    /** Tries in the app on top of the server's own retries, for when our server itself can't be reached. */
    const val APP_TRIES = 2

    /**
     * [lookupStatus] is blank until a lookup has finished. The name is shown for confirmation when found; when the
     * lookup fails the person can still carry on by confirming the number itself (never a dead end).
     */
    fun problem(mode: String, registered: String?, other: String, otherConfirm: String, network: String, lookupStatus: String?, confirmed: Boolean): String? {
        if (mode != OTHER) {
            if (registered == null) return "Go back and enter a valid mobile number."
            if (networkFor(registered) == null) return "Your registered number isn't on Airtel, MTN or Zamtel. Choose another number to be paid on."
        } else {
            if (Validation.normaliseMsisdn(other) == null) return if (Dialing.of(other).code == "ZM") "Enter a valid Airtel, MTN or Zamtel number." else "Enter a valid mobile number."
            if (Dialing.of(other).code != Dialing.of(registered ?: "").code) return "Use a number in the same country as your registered number."
            if (other.filter(Char::isDigit) != otherConfirm.filter(Char::isDigit)) return "The payout numbers don't match."
            val detected = networkFor(other)
            if (detected != null && detected != network) return "That number is on $detected, not $network. Choose $detected."
        }
        if (lookupStatus.isNullOrBlank()) return "Wait while we check the name on this wallet."
        if (!confirmed) return "Confirm that this is the number you want to be paid on."
        return null
    }
}
