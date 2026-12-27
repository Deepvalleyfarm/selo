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
                       val material: String? = null, val sizeChart: List<SizeChartRow> = emptyList(), val shownSize: String? = null)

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
            (m["sizeChart"] as? List<*>).orEmpty().mapNotNull { r -> (r as? Map<String, Any?>)?.let { SizeChartRow(it["size"] as? String ?: "", (it["measurements"] as? Map<String, Any?>).orEmpty().mapValues { (_, v) -> v.toString() }) } }, m["shownSize"] as? String)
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

/** What the AI drafted from the seller's photos (all editable; brand/material are suggestions to confirm). */
data class FashionDraft(
    val title: String, val description: String, val features: List<String>, val colours: List<String>, val patterns: List<String>,
    val department: String?, val productType: String?, val audience: String?, val style: List<String>, val occasion: List<String>,
    val keywords: List<String>, val tags: List<String>, val whatsapp: String, val facebook: String, val tiktok: String, val hashtags: List<String>,
    val brandSuggestion: String?, val materialSuggestion: String?, val removed: List<String>,
)
data class EnhancedPhoto(val id: String, val label: String, val url: String)

object FashionStudio {
    val TYPES = mapOf(
        "clothing" to listOf("T-shirts & tops", "Shirts & blouses", "Dresses", "Skirts", "Trousers & pants", "Jeans & denim", "Shorts", "Jackets & coats", "Hoodies & sweaters",
            "Suits & formal wear", "Tracksuits & sportswear", "Leggings", "Underwear & lingerie", "Nightwear & pyjamas", "Swimwear", "Traditional & cultural clothing",
            "School uniforms", "Workwear & protective clothing", "Maternity clothing", "Baby clothing", "Clothing sets & matching outfits"),
        "footwear" to listOf("Sneakers", "Sports shoes", "Running shoes", "Formal shoes", "Casual shoes", "Sandals", "Slippers", "Boots", "High heels", "Flats", "Loafers",
            "School shoes", "Baby shoes", "Children's shoes", "Safety footwear"),
        "accessories" to listOf("Handbags", "Backpacks", "Wallets", "Belts", "Hats & caps", "Sunglasses", "Watches", "Jewellery", "Scarves", "Socks", "Other accessories"))
    val PROMPTS = listOf("Create a premium advertisement", "Make it look like a professional fashion catalogue", "Promotional advert with a 15% discount", "Short, fun post for TikTok")

    @Suppress("UNCHECKED_CAST")
    fun parseDraft(m: Map<*, *>): FashionDraft {
        fun l(k: String, src: Map<*, *> = m) = (src[k] as? List<*>).orEmpty().map { it.toString() }
        val social = m["social"] as? Map<*, *> ?: emptyMap<String, Any>()
        val sug = m["suggestions"] as? Map<*, *> ?: emptyMap<String, Any>()
        return FashionDraft(m["title"] as? String ?: "", m["description"] as? String ?: "", l("features"), l("colours"), l("patterns"),
            m["department"] as? String, m["productType"] as? String, m["audience"] as? String, l("style"), l("occasion"), l("keywords"), l("tags"),
            social["whatsapp"] as? String ?: "", social["facebook"] as? String ?: "", social["tiktok"] as? String ?: "", l("hashtags", social),
            sug["brand"] as? String, sug["material"] as? String, l("removed"))
    }
}

/** Fashion hub page (server fashion_browse): cards, filter counts and the next page. */
/** Admin settings the app follows: extra product types per department and templates switched off in the back office. */
data class FashionSettings(val enabled: Boolean = false, val productTypes: Map<String, List<String>> = FashionStudio.TYPES, val disabledTemplates: Set<String> = emptySet(), val maxPhotos: Int = 8) {
    fun types(department: String?): List<String> = productTypes[department ?: ""].orEmpty().ifEmpty { FashionStudio.TYPES[department ?: ""].orEmpty() }
    companion object {
        @Suppress("UNCHECKED_CAST")
        fun parse(r: Map<*, *>): FashionSettings {
            val pt = (r["productTypes"] as? Map<*, *>).orEmpty().mapNotNull { (k, v) -> (k as? String)?.let { it to (v as? List<*>).orEmpty().mapNotNull { x -> x as? String } } }.toMap()
            return FashionSettings(r["enabled"] == true, FashionStudio.TYPES.mapValues { (k, d) -> (d + pt[k].orEmpty()).distinct() },
                (r["disabledTemplates"] as? List<*>).orEmpty().mapNotNull { it as? String }.toSet(), (r["maxPhotos"] as? Number)?.toInt() ?: 8)
        }
    }
}

/** A seller's named group of products ("Summer Collection"); each product keeps its own price, sizes and stock. */
data class FashionCollection(val id: String, val name: String, val sellerName: String = "", val listingIds: List<String> = emptyList(), val count: Int = listingIds.size) {
    companion object {
        fun parse(raw: Any?): List<FashionCollection> = (raw as? List<*>).orEmpty().mapNotNull { r -> (r as? Map<*, *>)?.let { m ->
            val ids = (m["listingIds"] as? List<*>).orEmpty().map { it.toString() }
            FashionCollection(m["id"] as? String ?: return@mapNotNull null, m["name"] as? String ?: "", m["sellerName"] as? String ?: "", ids, (m["count"] as? Number)?.toInt() ?: ids.size) } }
    }
}

data class FashionFacet(val value: String, val n: Int)
data class FashionPage(val items: List<selo.Nachipa01.data.model.Listing>, val fromNgwee: Map<String, Long>, val total: Int, val nextOffset: Int?,
                       val sizes: List<FashionFacet>, val colours: List<FashionFacet>, val productTypes: List<FashionFacet>, val brands: List<FashionFacet>,
                       val materials: List<FashionFacet>, val minPrice: Long?, val maxPrice: Long?)
data class FashionFilters(val section: String? = null, val productType: String? = null, val size: String? = null, val colour: String? = null, val brand: String? = null,
                          val material: String? = null, val style: String? = null, val occasion: String? = null, val minPrice: Long? = null, val maxPrice: Long? = null,
                          val province: String? = null, val inStock: Boolean = false, val discounted: Boolean = false, val sort: String = "newest",
                          val collectionId: String? = null) {
    fun toMap() = mapOf("collectionId" to collectionId, "section" to section, "productType" to productType, "size" to size, "colour" to colour, "brand" to brand, "material" to material, "style" to style,
        "occasion" to occasion, "minPrice" to minPrice, "maxPrice" to maxPrice, "province" to province, "inStock" to inStock, "discounted" to discounted, "sort" to sort)
    /** How many filters are set besides the section (for the "Filters (3)" button). */
    val count get() = listOfNotNull(productType, size, colour, brand, material, style, occasion, minPrice, maxPrice, province).size + (if (inStock) 1 else 0) + (if (discounted) 1 else 0)
}

object FashionHub {
    val SECTIONS = listOf(null to "All", "women" to "Women", "men" to "Men", "girls" to "Girls", "boys" to "Boys", "children" to "Children", "baby" to "Baby",
        "footwear" to "Shoes", "accessories" to "Accessories")
    val STYLES = listOf("casual", "formal", "streetwear", "smart casual", "sporty", "traditional")
    val OCCASIONS = listOf("everyday", "office", "weddings", "church", "parties", "school", "holidays")

    /** Same matching as the server (used offline and in demo mode). */
    fun matches(l: selo.Nachipa01.data.model.Listing, f: FashionFilters): Boolean {
        val fx = l.fashion
        val aud = mapOf("women" to listOf("women", "unisex"), "men" to listOf("men", "unisex"), "boys" to listOf("boys", "children"), "girls" to listOf("girls", "children"),
            "children" to listOf("children", "boys", "girls"), "baby" to listOf("babies", "newborns"))
        f.section?.let { s -> aud[s]?.let { if (fx?.audience !in it) return false }; if (s == "footwear" && fx?.department != "footwear") return false; if (s == "accessories" && fx?.department != "accessories") return false }
        if (f.productType != null && !f.productType.equals(fx?.productType, true)) return false
        val inStock = l.variants.filter { it.stock > 0 }
        if (f.size != null && inStock.none { it.size.equals(f.size, true) }) return false
        if (f.colour != null && inStock.none { it.colour.equals(f.colour, true) }) return false
        if (f.size != null && f.colour != null && inStock.none { it.size.equals(f.size, true) && it.colour.equals(f.colour, true) }) return false
        if (f.brand != null && !f.brand.equals(fx?.brand, true)) return false
        if (f.inStock && l.stock <= 0) return false
        if (f.discounted && l.discountPct <= 0 && l.discountNgwee <= 0 && l.promoLabel == null) return false
        return true
    }
}
