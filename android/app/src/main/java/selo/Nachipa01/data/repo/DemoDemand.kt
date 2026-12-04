package selo.Nachipa01.data.repo

import selo.Nachipa01.data.model.*

/** Demo/offline demand map (Lusaka zones, illustrative counts) and the parser for the server's answer. */
object DemoDemand {
    private val groups = listOf("food" to "Food", "groceries" to "Groceries", "retail" to "Retail", "electronics" to "Electronics",
        "household" to "Household goods", "hardware" to "Hardware & building", "general" to "General merchandise", "parcels" to "Parcels", "other" to "Other eligible deliveries")
    private data class Z(val id: String, val name: String, val lat: Double, val lng: Double, val c: Map<String, Int>, val riders: Int, val incoming: Int)
    private val zs = listOf(
        Z("cbd", "Lusaka CBD", -15.4167, 28.2833, mapOf("food" to 12, "groceries" to 8, "retail" to 7, "parcels" to 9, "other" to 2), 5, 2),
        Z("woodlands", "Woodlands", -15.4300, 28.3200, mapOf("food" to 3, "parcels" to 9, "groceries" to 2), 2, 1),
        Z("kabulonga", "Kabulonga", -15.4080, 28.3350, mapOf("groceries" to 5, "retail" to 4, "food" to 2), 3, 0),
        Z("chilenje", "Chilenje", -15.4500, 28.2700, mapOf("food" to 12, "parcels" to 1), 4, 1),
        Z("matero", "Matero", -15.3700, 28.2500, mapOf("food" to 1), 3, 0),
    )
    private fun level(p: Int) = when { p >= 15 -> "very_high" to "#DC2626"; p >= 8 -> "high" to "#F97316"; p >= 3 -> "moderate" to "#EAB308"; else -> "low" to "#16A34A" }

    fun map(filter: String): DemandMap {
        val f = if (filter == "all" || groups.any { it.first == filter }) filter else "all"
        val zones = zs.map { z ->
            val n = if (f == "all") z.c.values.sum() else z.c[f] ?: 0
            val (lv, col) = level(n)
            val score = if (n == 0) 0 else (100 * (1 - Math.exp(-n / (z.riders + .5 * z.incoming + 1) / 2.0)) * .9).toInt().coerceIn(1, 100)
            DemandZone(z.id, z.name, z.lat, z.lng, 2000, lv, col, n + 2, n, n, 0, n / 3, n / 2, n, z.riders, z.incoming, score, score, n, 0, null, null,
                groups.filter { (z.c[it.first] ?: 0) > 0 }.map { DemandCount(it.first, it.second, z.c[it.first]!!, z.c[it.first]!!) }, z.id == "cbd")
        }.sortedByDescending { it.score }
        val filters = listOf(DemandFilter("all", "All categories", zs.sumOf { it.c.values.sum() })) +
            groups.map { (id, l) -> DemandFilter(id, l, zs.sumOf { it.c[id] ?: 0 }) }
        return DemandMap(System.currentTimeMillis(), f, filters.first { it.id == f }.label, "Motorbike", filters, zones, zones.firstOrNull { it.score > 0 }?.zoneId,
            "all", emptyList(), filters.drop(1))
    }

    private fun Any?.i() = (this as? Number)?.toInt() ?: 0
    private fun Any?.s() = this as? String ?: ""
    @Suppress("UNCHECKED_CAST")
    fun parse(m: Map<*, *>): DemandMap {
        fun fl(x: Any?) = (x as? List<Map<*, *>>).orEmpty().map { DemandFilter(it["id"].s(), it["label"].s(), it["unassigned"].i()) }
        val zones = (m["zones"] as? List<Map<*, *>>).orEmpty().map { z ->
            DemandZone(z["zoneId"].s(), z["name"].s(), (z["lat"] as Number).toDouble(), (z["lng"] as Number).toDouble(), z["radiusM"].i().takeIf { it > 0 } ?: 2000,
                z["level"].s(), z["colour"].s().ifBlank { "#16A34A" }, z["active"].i(), z["unassigned"].i(), z["ready"].i(), z["preparing"].i(),
                z["new15"].i(), z["new30"].i(), z["new60"].i(), z["availableRiders"].i(), z["incomingRiders"].i(), z["zoneScore"].i(), z["score"].i(),
                z["feasible"].i(), z["notFeasible"].i(), (z["distanceKm"] as? Number)?.toDouble(), (z["etaMin"] as? Number)?.toInt(),
                (z["breakdown"] as? List<Map<*, *>>).orEmpty().map { DemandCount(it["id"].s(), it["label"].s(), it["unassigned"].i(), it["active"].i()) },
                z["myZone"] == true)
        }
        val alerts = m["alerts"] as? Map<*, *>
        return DemandMap((m["generatedAtMs"] as? Number)?.toLong() ?: 0L, m["filter"].s().ifBlank { "all" }, m["filterLabel"].s(), m["vehicle"] as? String,
            fl(m["filters"]), zones, m["best"] as? String, alerts?.get("mode").s().ifBlank { "all" }, (alerts?.get("groups") as? List<String>).orEmpty(), fl(m["alertGroups"]))
    }
}
