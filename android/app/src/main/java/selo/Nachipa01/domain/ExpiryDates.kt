package selo.Nachipa01.domain

import java.time.LocalDate

/**
 * Document expiry dates typed during sign-up (driver's licence, insurance, roadworthiness). People write them the way
 * they appear on Zambian documents — 26/03/2029 — so day-first dates are accepted as well as 2029-03-26, and the server
 * always receives YYYY-MM-DD. Impossible years (a typo like 3029) are caught here, not at the final submit.
 */
object ExpiryDates {
    /** Documents are not issued for more than this many years ahead; the server refuses anything beyond 30. */
    const val MAX_YEARS_AHEAD = 15L
    private val ISO = Regex("^(\\d{4})[-/.](\\d{1,2})[-/.](\\d{1,2})$")
    private val DAY_FIRST = Regex("^(\\d{1,2})[-/. ](\\d{1,2})[-/. ](\\d{4})$")

    fun parse(input: String?): LocalDate? {
        val v = input.orEmpty().trim()
        val (y, m, d) = ISO.find(v)?.destructured?.let { (y, m, d) -> Triple(y, m, d) }
            ?: DAY_FIRST.find(v)?.destructured?.let { (d, m, y) -> Triple(y, m, d) } ?: return null
        return runCatching { LocalDate.of(y.toInt(), m.toInt(), d.toInt()) }.getOrNull()
    }

    /** YYYY-MM-DD for the server, or the text unchanged if it isn't a date. */
    fun iso(input: String?): String = parse(input)?.toString() ?: input.orEmpty().trim()

    /** 26/03/2029, the way it's shown back to the person. */
    fun display(d: LocalDate): String = "%02d/%02d/%04d".format(d.dayOfMonth, d.monthValue, d.year)

    /** Why this date can't be used (null = fine). */
    fun problem(input: String?, label: String, required: Boolean, today: LocalDate = LocalDate.now()): String? {
        val v = input.orEmpty().trim()
        if (v.isBlank()) return if (required) "Enter the $label, for example 26/03/2029." else null
        val d = parse(v) ?: return "Enter the $label as day/month/year, for example 26/03/2029."
        if (d.isBefore(today)) return "The $label has passed. Renew it before you apply."
        if (d.isAfter(today.plusYears(MAX_YEARS_AHEAD))) return "Check the year of the $label: ${display(d)} is more than $MAX_YEARS_AHEAD years away."
        return null
    }
}
