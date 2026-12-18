package selo.Nachipa01.domain

/**
 * SeloNaChipa partner codes (partner onboarding): "P" + country + 6 characters, plus an optional 2-character field-agent
 * suffix, e.g. PZM7KQ3XD or PZM7KQ3XDA4 (shown as PZM-7KQ3XD). The server decides whether a code links an account;
 * the app only recognises the shape to show the partner's name before sign-up.
 */
object PartnerCode {
    private const val A = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"
    private val RX = Regex("^P[A-Z]{2}[$A]{6}([$A]{2})?$")
    fun normalise(v: String?): String = v.orEmpty().uppercase().filter { it.isLetterOrDigit() }.take(16)
    fun isPartnerCode(v: String?): Boolean = RX.matches(normalise(v))
    fun format(v: String?): String { val c = normalise(v); return if (!isPartnerCode(c)) c else "${c.take(3)}-${c.substring(3, 9)}" + (if (c.length > 9) "-${c.substring(9)}" else "") }
}
