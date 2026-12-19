package selo.Nachipa01.domain

import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/** Times on an order's progress list: "12:25" today, "18 Dec, 12:25" on other days. Never the raw server value. */
object TimelineTime {
    fun of(epochMs: Long, nowMs: Long = System.currentTimeMillis(), tz: TimeZone = TimeZone.getDefault()): String {
        val day = SimpleDateFormat("yyyyMMdd", Locale.UK).apply { timeZone = tz }
        val pattern = if (day.format(Date(epochMs)) == day.format(Date(nowMs))) "HH:mm" else "d MMM, HH:mm"
        return SimpleDateFormat(pattern, Locale.UK).apply { timeZone = tz }.format(Date(epochMs))
    }

    /** Whatever the server stored (a timestamp, a date, milliseconds or text) as a short time; blank when unknown. */
    fun ofAny(v: Any?, nowMs: Long = System.currentTimeMillis(), tz: TimeZone = TimeZone.getDefault()): String = when (v) {
        null -> ""
        is Date -> of(v.time, nowMs, tz)
        is Number -> of(v.toLong(), nowMs, tz)
        is String -> v.take(16)
        else -> ""
    }
}
