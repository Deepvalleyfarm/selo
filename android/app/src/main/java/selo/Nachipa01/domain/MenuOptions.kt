package selo.Nachipa01.domain

/**
 * Restaurant menu options on a listing (Phase 3): groups such as "Meal size" or "Extras" with priced options.
 * The app validates picks the same way the server does (restaurants/kitchen.ts priceModifiers) so the buyer sees
 * what's missing before paying; the server prices them again and is the authority.
 */
object MenuOptions {
    data class Option(val id: String, val name: String, val priceNgwee: Long, val available: Boolean = true)
    data class Group(val id: String, val name: String, val required: Boolean, val min: Int, val max: Int, val options: List<Option>)
    /** group id → option ids */
    typealias Picks = Map<String, List<String>>

    @Suppress("UNCHECKED_CAST")
    fun parse(raw: Any?): List<Group> = (raw as? List<Map<String, Any?>>).orEmpty().mapNotNull { g ->
        val options = (g["options"] as? List<Map<String, Any?>>).orEmpty().mapNotNull { o ->
            val id = o["id"] as? String ?: return@mapNotNull null
            Option(id, o["name"] as? String ?: "", (o["priceNgwee"] as? Number)?.toLong() ?: 0, o["available"] != false)
        }
        val id = g["id"] as? String ?: return@mapNotNull null
        if (options.isEmpty()) null else Group(id, g["name"] as? String ?: "", g["required"] == true,
            (g["min"] as? Number)?.toInt() ?: 0, (g["max"] as? Number)?.toInt() ?: 1, options)
    }

    /** The first problem with these picks, or null. */
    fun problem(groups: List<Group>, picks: Picks): String? {
        for (g in groups) {
            val chosen = picks[g.id].orEmpty().distinct()
            if (chosen.size < g.min) return if (g.min == 1) "Choose an option for ${g.name}." else "Choose at least ${g.min} for ${g.name}."
            if (chosen.size > g.max) return "Choose at most ${g.max} for ${g.name}."
            chosen.forEach { id -> val o = g.options.firstOrNull { it.id == id } ?: return "That ${g.name} option is no longer on the menu."
                if (!o.available) return "${o.name} is not available right now." }
        }
        return null
    }

    fun extraNgwee(groups: List<Group>, picks: Picks): Long =
        groups.sumOf { g -> picks[g.id].orEmpty().distinct().sumOf { id -> g.options.firstOrNull { it.id == id }?.priceNgwee ?: 0 } }

    fun labels(groups: List<Group>, picks: Picks): List<String> = groups.flatMap { g ->
        picks[g.id].orEmpty().distinct().mapNotNull { id -> g.options.firstOrNull { it.id == id }?.name } }

    /** Tapping an option: radio when a group takes one, checkbox (up to max) otherwise. */
    fun toggle(g: Group, picks: Picks, optionId: String): Picks {
        val cur = picks[g.id].orEmpty()
        val next = when {
            optionId in cur -> if (g.required && g.max == 1) cur else cur - optionId
            g.max == 1 -> listOf(optionId)
            cur.size >= g.max -> cur
            else -> cur + optionId
        }
        return picks + (g.id to next)
    }

    /** Required single-choice groups start on their first available option, so most dishes need no tap. */
    fun defaults(groups: List<Group>): Picks = groups.filter { it.required && it.max == 1 }
        .mapNotNull { g -> g.options.firstOrNull { it.available }?.let { g.id to listOf(it.id) } }.toMap()
}
