package selo.Nachipa01.domain

import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToLong

/** Plot dimensions → area, the same rules as the server (functions/src/realestate/core.ts parseDimensions / areaBreakdown). */
object PlotSize {
    data class Dims(val lengthM: Double, val widthM: Double, val m2: Double)
    private val RX = Regex("""^(\d+(?:\.\d+)?)\s*(m|metres?|meters?|ft|feet|')?\s*(?:x|×|\*|by)\s*(\d+(?:\.\d+)?)\s*(m|metres?|meters?|ft|feet|')?$""")

    fun parse(raw: String?): Dims? {
        val t = (raw ?: "").lowercase().replace(",", ".").replace(Regex("\\s+"), " ").trim()
        val m = RX.find(t) ?: return null
        val feet = listOf(m.groupValues[2], m.groupValues[4]).any { it == "ft" || it == "feet" || it == "'" }
        val k = if (feet) 0.3048 else 1.0
        val a = m.groupValues[1].toDouble() * k; val b = m.groupValues[3].toDouble() * k
        if (!(a > 0 && b > 0 && a < 100_000 && b < 100_000)) return null
        return Dims(max(a, b), min(a, b), (a * b * 100).roundToLong() / 100.0)
    }

    private fun n(x: Double, dp: Int = 2): String { val f = "%,.${dp}f".format(x); return if (f.contains('.')) f.trimEnd('0').trimEnd('.') else f }

    /** "3,500 m² · 0.86 acres · 0.35 ha" */
    fun breakdown(m2: Double): String {
        val acres = m2 / 4046.8564224; val ha = m2 / 10_000
        return "${n(m2)} m² · ${n(acres)} acre${if (kotlin.math.abs(acres - 1) < 0.005) "" else "s"} · ${n(ha)} ha"
    }
}
