package selo.Nachipa01.domain

/**
 * Fashion sizes and colours on the phone (Phase 2). The server owns the stock and the rules (fashion/variants.ts);
 * this only reads what it sends and helps the buyer pick an in-stock combination and the seller fill the grid.
 */
data class ListingVariant(val id: String, val colour: String, val sizeSystem: String, val size: String, val sku: String, val priceNgwee: Long?, val stock: Int) {
    val label get() = if (colour.isBlank()) size else "$colour / $size"
}

data class SizeSystem(val id: String, val label: String, val kind: String, val audiences: List<String>, val sizes: List<String>, val footCm: Map<String, Double> = emptyMap())

/** One row of the seller's own size chart ("M" → chest 96 cm, waist 80 cm). */
data class SizeChartRow(val size: String, val measurements: Map<String, String>)

data class FashionInfo(val audience: String? = null, val department: String? = null, val productType: String? = null, val brand: String? = null,
                       val material: String? = null, val sizeChart: List<SizeChartRow> = emptyList())

object Fashion {
    val AUDIENCES = listOf("men" to "Men", "women" to "Women", "unisex" to "Unisex", "boys" to "Boys", "girls" to "Girls", "children" to "Children",
        "babies" to "Babies", "newborns" to "Newborns")
    val DEPARTMENTS = listOf("clothing" to "Clothing", "footwear" to "Shoes & footwear", "accessories" to "Accessories")

    @Suppress("UNCHECKED_CAST")
    fun parseVariants(raw: Any?): List<ListingVariant> = (raw as? List<*>).orEmpty().mapNotNull { r ->
        val m = r as? Map<String, Any?> ?: return@mapNotNull null
        val id = m["id"] as? String ?: return@mapNotNull null
        ListingVariant(id, m["colour"] as? String ?: "", m["sizeSystem"] as? String ?: "", m["size"] as? String ?: "", m["sku"] as? String ?: "",
            (m["priceNgwee"] as? Number)?.toLong(), (m["stock"] as? Number)?.toInt() ?: 0)
    }

    @Suppress("UNCHECKED_CAST")
    fun parseSystems(raw: Any?): List<SizeSystem> = (raw as? List<*>).orEmpty().mapNotNull { r ->
        val m = r as? Map<String, Any?> ?: return@mapNotNull null
        SizeSystem(m["id"] as? String ?: return@mapNotNull null, m["label"] as? String ?: "", m["kind"] as? String ?: "custom",
            (m["audiences"] as? List<*>).orEmpty().map { it.toString() }, (m["sizes"] as? List<*>).orEmpty().map { it.toString() },
            (m["footCm"] as? Map<String, Any?>).orEmpty().mapNotNull { (k, v) -> (v as? Number)?.toDouble()?.let { k to it } }.toMap())
    }

    @Suppress("UNCHECKED_CAST")
    fun parseInfo(raw: Any?): FashionInfo? {
        val m = raw as? Map<String, Any?> ?: return null
        return FashionInfo(m["audience"] as? String, m["department"] as? String, m["productType"] as? String, m["brand"] as? String, m["material"] as? String,
            (m["sizeChart"] as? List<*>).orEmpty().mapNotNull { r -> (r as? Map<String, Any?>)?.let { SizeChartRow(it["size"] as? String ?: "", (it["measurements"] as? Map<String, Any?>).orEmpty().mapValues { (_, v) -> v.toString() }) } })
    }

    /** Colours in the seller's order; "" when the product has no colours. */
    fun colours(vs: List<ListingVariant>) = vs.map { it.colour }.distinct()
    /** Sizes for a colour (all sizes when there are no colours), in the seller's order, with whether each is in stock. */
    fun sizes(vs: List<ListingVariant>, colour: String?): List<Pair<String, Boolean>> =
        vs.filter { colour == null || it.colour == colour }.groupBy { it.size }.map { (size, l) -> size to l.any { it.stock > 0 } }
    fun colourInStock(vs: List<ListingVariant>, colour: String) = vs.any { it.colour == colour && it.stock > 0 }
    fun find(vs: List<ListingVariant>, colour: String?, size: String?) = vs.firstOrNull { (colour == null || it.colour == colour) && it.size == size }

    /** What stops Add to cart, or null when the choice is buyable. */
    fun problem(vs: List<ListingVariant>, colour: String?, size: String?, qty: Int): String? {
        if (vs.isEmpty()) return null
        val needsColour = colours(vs).any { it.isNotBlank() }
        if (needsColour && colour == null) return "Choose a colour."
        if (size == null) return "Choose a size."
        val v = find(vs, colour, size) ?: return "That size isn't available in this colour."
        if (v.stock <= 0) return "${v.label} is sold out. Choose another size."
        if (qty > v.stock) return "Only ${v.stock} left in ${v.label}."
        return null
    }

    /** Size guide rows: the seller's chart first; otherwise the standard table for the system (marked approximate). */
    fun guide(info: FashionInfo?, system: SizeSystem?): Pair<List<Pair<String, String>>, Boolean> {
        if (info != null && info.sizeChart.isNotEmpty())
            return info.sizeChart.map { r -> r.size to r.measurements.entries.joinToString(" · ") { "${it.key} ${it.value}" } } to false
        if (system == null) return emptyList<Pair<String, String>>() to true
        if (system.footCm.isNotEmpty()) return system.sizes.mapNotNull { s -> system.footCm[s]?.let { s to "foot length ≈ ${"%.1f".format(it)} cm" } } to true
        return system.sizes.map { it to system.label } to true
    }

    /** Seller grid: every chosen colour × size, keeping stock, price and SKU already typed for a combination. */
    fun grid(colours: List<String>, system: String, sizes: List<String>, existing: List<ListingVariant>): List<ListingVariant> =
        (colours.ifEmpty { listOf("") }).flatMap { c -> sizes.map { s ->
            existing.firstOrNull { it.colour == c && it.size == s && it.sizeSystem == system } ?: ListingVariant("", c, system, s, "", null, 0)
        } }
}
