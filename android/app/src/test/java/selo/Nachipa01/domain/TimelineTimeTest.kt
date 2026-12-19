package selo.Nachipa01.domain

import org.junit.Assert.assertEquals
import org.junit.Test
import java.util.Date
import java.util.TimeZone

class TimelineTimeTest {
    private val lusaka = TimeZone.getTimeZone("Africa/Lusaka")
    private val paid = 1797675952263L // 19 Dec 2026, 12:25:52 in Lusaka

    @Test fun todayShowsTheClockTime() = assertEquals("12:25", TimelineTime.of(paid, paid + 7 * 60_000, lusaka))
    @Test fun otherDaysShowTheDate() = assertEquals("19 Dec, 12:25", TimelineTime.of(paid, paid + 2 * 86_400_000, lusaka))
    @Test fun neverTheRawServerValue() {
        assertEquals("12:25", TimelineTime.ofAny(Date(paid), paid, lusaka))
        assertEquals("", TimelineTime.ofAny(Any(), paid, lusaka))
        assertEquals("now", TimelineTime.ofAny("now", paid, lusaka))
    }
}
