package selo.Nachipa01.domain.adstudio

import selo.Nachipa01.domain.adstudio.SeloAiDirector.Style

/**
 * Selo AI for real estate: templates in the style of the leading property portals and agencies (listing cards with a
 * facts bar, photo galleries with a thumbnail grid, full-screen lightbox headers, "just listed" and "new price" boards,
 * open-house cards, "to let" boards, luxury estate frames and land-plot sheets), filled only from the seller's listing.
 * Nothing is invented: "new price" only when the listing's history has a higher earlier price, an open-house date only
 * when the seller types one, a payment estimate only when the seller types it, the deposit only from the rental terms.
 */
object PropertyAdDirector {
    /** The property, as the seller listed it. Blank or null = not provided. */
    data class Property(
        val title: String = "", val purpose: String = "SALE", val category: String = "RESIDENTIAL",
        val bedrooms: Int? = null, val bathrooms: Int? = null, val floorArea: String = "", val plot: String = "", val parking: Int? = null, val floors: Int? = null,
        val furnishing: String = "", val landUse: String = "", val tenure: String = "", val survey: String = "", val units: Int? = null, val completion: String = "",
        val offPlan: Boolean = false, val developmentName: String = "", val propertyUse: String = "", val facilities: List<String> = emptyList(),
        val price: String = "", val wasPrice: String = "", val deposit: String = "", val minMonths: Int? = null, val seller: String = "", val verified: Boolean = false,
        val docsReviewed: Boolean = false, val suburb: String = "", val town: String = "", val province: String = "",
        // Land, farm and commercial details (blank = not provided)
        val dimensions: String = "", val road: String = "", val electricity: String = "", val water: String = "", val subdivision: String = "",
        val zoning: String = "", val tenancy: String = "", val loading: String = "", val storage: String = "", val power: String = "", val suitableFor: String = "",
        val accessibility: String = "",
        /** Asking price divided by the listed size, e.g. "≈ K75,000 / acre" (arithmetic on the listing, never an estimate of value). */
        val pricePer: String = "",
    ) {
        /** A detail that says something (not blank, "none", "no" or "n/a"). */
        fun has(v: String) = v.isNotBlank() && !Regex("^(none|no|n/?a|nil|not available)\\b", RegexOption.IGNORE_CASE).containsMatchIn(v.trim())
        val hasWater get() = has(water) || facilities.any { Regex("borehole|water tank|dam", RegexOption.IGNORE_CASE).containsMatchIn(it) }
        val hasBorehole get() = facilities.any { it.equals("Borehole", true) } || Regex("borehole", RegexOption.IGNORE_CASE).containsMatchIn(water)
        val isServiced get() = isLand && has(electricity) && hasWater
        val isTitled get() = tenure.startsWith("Title deed", true) || tenure.startsWith("Certificate of title", true)
        val isResidentialLand get() = isLand && !isFarm && (landUse.isBlank() || landUse.equals("Residential", true) || landUse.equals("Mixed use", true))
        val isCommercialLand get() = isLand && Regex("commercial|industrial|mixed", RegexOption.IGNORE_CASE).containsMatchIn(landUse)
        private val useText get() = "$title $propertyUse $suitableFor"
        val isOffice get() = isCommercial && Regex("office", RegexOption.IGNORE_CASE).containsMatchIn(useText)
        val isWarehouse get() = isCommercial && (category == "INDUSTRIAL" || Regex("warehouse|industrial|factory|storage|depot|workshop", RegexOption.IGNORE_CASE).containsMatchIn(useText))
        val isRetail get() = isCommercial && Regex("shop|retail|mall|showroom|store|restaurant", RegexOption.IGNORE_CASE).containsMatchIn(useText)
        val isTenanted get() = isCommercial && has(tenancy) && !Regex("vacant|empty", RegexOption.IGNORE_CASE).containsMatchIn(tenancy)
        val isRent get() = purpose == "RENT"
        val isLand get() = category == "LAND" || category == "AGRICULTURAL"
        val isFarm get() = category == "AGRICULTURAL" || Regex("farm|smallholding|agric", RegexOption.IGNORE_CASE).containsMatchIn(title)
        val isCommercial get() = category == "COMMERCIAL" || category == "INDUSTRIAL"
        val isDevelopment get() = category == "DEVELOPMENT"
        val isApartment get() = Regex("apartment|\\bflat\\b|studio|penthouse|condo", RegexOption.IGNORE_CASE).containsMatchIn(title)
        /** Pool, five or more bedrooms, or "villa/mansion/estate" in the title. */
        val isLuxury get() = facilities.any { it.equals("Pool", true) } || (bedrooms ?: 0) >= 5 || Regex("villa|mansion|luxury|executive|estate home|penthouse", RegexOption.IGNORE_CASE).containsMatchIn(title)
        val isFamily get() = (bedrooms ?: 0) >= 3 && category == "RESIDENTIAL"
        val isStarter get() = category == "RESIDENTIAL" && (bedrooms ?: 99) in 0..2
        /** "House", "Apartment", "Plot", "Office"… from the title, else from the category. */
        val kind: String get() {
            val t = title.lowercase()
            return when {
                Regex("penthouse").containsMatchIn(t) -> "Penthouse"
                Regex("apartment|\\bflat\\b").containsMatchIn(t) -> "Apartment"
                Regex("townhouse|town house|cluster").containsMatchIn(t) -> "Townhouse"
                Regex("villa").containsMatchIn(t) -> "Villa"
                Regex("cottage").containsMatchIn(t) -> "Cottage"
                Regex("farm|smallholding").containsMatchIn(t) -> "Farm"
                Regex("\\bplot|\\bstand\\b|\\bland\\b").containsMatchIn(t) -> "Plot"
                Regex("warehouse").containsMatchIn(t) -> "Warehouse"
                Regex("office").containsMatchIn(t) -> "Office space"
                Regex("\\bshop|retail").containsMatchIn(t) -> "Shop"
                Regex("house|home|bungalow").containsMatchIn(t) -> "House"
                else -> when (category) { "LAND" -> "Land"; "AGRICULTURAL" -> "Farm land"; "COMMERCIAL" -> "Commercial property"; "INDUSTRIAL" -> "Industrial property"
                    "DEVELOPMENT" -> "New development"; else -> "Home" }
            }
        }
        val purposeText get() = if (isRent) "to rent" else "for sale"
        val place get() = listOf(suburb, town).filter { it.isNotBlank() }.distinct().joinToString(", ")
        val where get() = suburb.ifBlank { town }
    }

    /** A property template: a [Style] plus a badge; {kind} {purpose} {where} {place} {town} {beds} {title} {dev} fill from the listing. */
    data class PropertyStyle(val style: Style, val tag: String? = null, val fits: (Property) -> Boolean = { true }, val boost: (Property) -> Int = { 0 })

    private val GENTLE = listOf("dolly_in", "pan_left", "pan_right", "dolly_out", "crane_up")
    private fun s(id: String, label: String, c1: String, c2: String, layout: String, font: String, accent: String, head: String, desc: String? = null, cta: String = "Book a viewing",
                  text: String = "#111827", fx: List<String> = emptyList(), cams: List<String> = GENTLE, tr: String = "fade", look: String = "natural", anim: String = "rise") =
        Style(id, label, "original", c1, c2, fx, cams, tr, look, layout, font, accent, headline = head, description = desc, cta = cta, textColour = text, anim = anim)

    val ALL: List<PropertyStyle> = listOf(
        PropertyStyle(s("re_card_clean", "Listing card · Clean", "#FFFFFF", "#F3F4F6", "listing_card", "bold", "#0F766E", "{title}", "{place}")),
        PropertyStyle(s("re_gallery_classic", "Photo gallery · Classic", "#FFFFFF", "#F3F4F6", "gallery", "bold", "#1D4ED8", "{kind} {purpose}", "{place}"), boost = { 1 }),
        PropertyStyle(s("re_lightbox_teal", "Lightbox · Teal header", "#0F766E", "#134E4A", "lightbox", "bold", "#0F766E", "{kind} {purpose} in {where}", "{place}", text = "#FFFFFF")),
        PropertyStyle(s("re_just_listed", "Just listed", "#FFFFFF", "#F3F4F6", "just_listed", "condensed", "#B3121F", "{title}", "{place}", tr = "wipe", look = "vivid"), tag = "Just listed"),
        PropertyStyle(s("re_new_price", "New price", "#FFFFFF", "#F3F4F6", "just_listed", "condensed", "#EA580C", "{title}", "{place}", tr = "flash", look = "vivid"),
            tag = "New price", fits = { it.wasPrice.isNotBlank() }, boost = { 5 }),
        PropertyStyle(s("re_open_house", "Open house", "#111827", "#000000", "open_house", "condensed", "#F59E0B", "{title}", "{place}", text = "#FFFFFF", fx = listOf("light_leaks"))),
        PropertyStyle(s("re_to_let", "To let board", "#16A34A", "#14532D", "to_let", "condensed", "#16A34A", "{kind} {purpose} in {where}", "{place}", "Apply to rent", text = "#FFFFFF"),
            tag = "To let", fits = { it.isRent }, boost = { 5 }),
        PropertyStyle(s("re_luxury", "Luxury estate", "#0B0B0C", "#000000", "luxury_estate", "elegant", "#D4AF37", "{title}", "{place}", "Book a private viewing", text = "#FFFFFF",
            fx = listOf("god_rays"), cams = listOf("dolly_in", "crane_down", "pan_right"), tr = "dip", look = "cinematic"), fits = { !it.isLand }, boost = { if (it.isLuxury) 5 else 0 }),
        PropertyStyle(s("re_family", "Family home", "#FFFFFF", "#F3F4F6", "listing_card", "rounded", "#0D9488", "Room for the whole family", "{place}", look = "warm"),
            fits = { it.category == "RESIDENTIAL" }, boost = { if (it.isFamily) 3 else -1 }),
        PropertyStyle(s("re_first_home", "Your first home", "#FFFFFF", "#F3F4F6", "gallery", "rounded", "#7C3AED", "Your first home", "{place}", look = "bright"),
            fits = { it.isStarter && !it.isRent }, boost = { 2 }),
        PropertyStyle(s("re_apartment", "City apartment", "#1E3A8A", "#0B1B45", "lightbox", "bold", "#1E3A8A", "Apartment {purpose} in {where}", "{place}", text = "#FFFFFF", look = "cool"),
            fits = { it.isApartment }, boost = { 4 }),
        PropertyStyle(s("re_land", "Land & plots", "#14532D", "#052E16", "land_plot", "condensed", "#FACC15", "{kind} {purpose} in {where}", "{place}", "Enquire now", text = "#FFFFFF",
            look = "warm"), fits = { it.isLand }, boost = { 6 }),
        PropertyStyle(s("re_farm", "Farm land", "#78350F", "#451A03", "land_plot", "condensed", "#84CC16", "Farm land {purpose} in {where}", "{place}", "Enquire now", text = "#FFFFFF",
            fx = listOf("god_rays"), look = "warm"), fits = { it.isLand }, boost = { if (it.isFarm) 7 else 0 }),
        PropertyStyle(s("re_commercial", "Commercial space", "#FFFFFF", "#F3F4F6", "gallery", "condensed", "#0F172A", "Space for your business", "{place}", "Arrange a site visit"),
            fits = { it.isCommercial }, boost = { 6 }),
        PropertyStyle(s("re_development", "New development", "#0F172A", "#020617", "lightbox", "condensed", "#0EA5E9", "{dev}", "{place}", "Register interest", text = "#FFFFFF"),
            tag = null, fits = { it.isDevelopment }, boost = { 6 }),
        PropertyStyle(s("re_card_navy", "Listing card · Navy", "#0B1F3A", "#06142A", "listing_card", "bold", "#F59E0B", "{title}", "{place}", text = "#FFFFFF")),
        PropertyStyle(s("re_gallery_dark", "Photo gallery · Dark", "#111827", "#030712", "gallery", "bold", "#22C55E", "{kind} {purpose}", "{place}", text = "#FFFFFF")),
        PropertyStyle(s("re_lightbox_charcoal", "Lightbox · Charcoal", "#1F2937", "#111827", "lightbox", "elegant", "#1F2937", "{kind} {purpose} in {where}", "{place}", text = "#FFFFFF")),
        PropertyStyle(s("re_weekend_viewing", "Weekend viewing", "#7C2D12", "#431407", "open_house", "rounded", "#FB923C", "{kind} {purpose}", "{place}", text = "#FFFFFF", look = "warm"),
            fits = { !it.isLand }),
        PropertyStyle(s("re_garden_green", "Garden green", "#FFFFFF", "#F0FDF4", "just_listed", "rounded", "#16A34A", "{title}", "{place}", look = "warm"),
            fits = { it.facilities.any { f -> f.equals("Garden", true) } }, boost = { 2 }),

        // ---------------- Land: data sheets and plot boards, like the leading land marketplaces' listing pages
        PropertyStyle(s("re_land_sheet", "Land data sheet", "#F7F5EF", "#EDE9DD", "land_sheet", "condensed", "#3F6212", "{kind} {purpose} in {where}", "{place}", "Enquire now", look = "warm"),
            fits = { it.isLand }, boost = { 7 }),
        PropertyStyle(s("re_land_build", "Build your dream home", "#FFFFFF", "#F3F4F6", "land_sheet", "rounded", "#B45309", "Build your dream home", "{place}", "Enquire now", look = "bright"),
            fits = { it.isResidentialLand }, boost = { 6 }),
        PropertyStyle(s("re_land_serviced", "Serviced plot", "#0F3D2E", "#052E16", "land_plot", "condensed", "#4ADE80", "Serviced plot in {where}", "{place}", "Enquire now", text = "#FFFFFF"),
            tag = "Water & power", fits = { it.isServiced }, boost = { 8 }),
        PropertyStyle(s("re_land_titled", "Titled land", "#14532D", "#052E16", "land_plot", "condensed", "#FDE047", "{kind} {purpose} in {where}", "{place}", "Enquire now", text = "#FFFFFF"),
            tag = "Title deed", fits = { it.isLand && it.isTitled }, boost = { 5 }),
        PropertyStyle(s("re_land_secure", "Your piece of land", "#0F172A", "#020617", "land_plot", "bold", "#F59E0B", "Your piece of {where}", "{place}", "Enquire now", text = "#FFFFFF",
            fx = listOf("god_rays"), look = "cinematic"), fits = { it.isLand }, boost = { 3 }),
        PropertyStyle(s("re_land_commercial", "Commercial land", "#0B1F3A", "#06142A", "land_sheet", "condensed", "#38BDF8", "Commercial land {purpose} in {where}", "{place}", "Arrange a site visit",
            text = "#FFFFFF"), fits = { it.isCommercialLand }, boost = { 8 }),

        // ---------------- Farms: farm boards with land, water and power tiles
        PropertyStyle(s("re_farm_board", "Farm board", "#3F2A14", "#1C1208", "farm_board", "condensed", "#A3E635", "{kind} {purpose} in {where}", "{place}", "Arrange a farm visit",
            text = "#FFFFFF", look = "warm"), fits = { it.isLand }, boost = { if (it.isFarm) 9 else 1 }),
        PropertyStyle(s("re_farm_water", "Borehole on site", "#0C4A6E", "#082F49", "farm_board", "condensed", "#38BDF8", "{kind} {purpose} in {where}", "{place}", "Arrange a farm visit",
            text = "#FFFFFF"), tag = "Borehole on site", fits = { it.isLand && it.hasBorehole }, boost = { if (it.isFarm) 8 else 3 }),
        PropertyStyle(s("re_farm_grow", "Room to grow", "#FEF3C7", "#FDE68A", "land_sheet", "rounded", "#92400E", "Room to grow in {where}", "{place}", "Arrange a farm visit", look = "warm"),
            fits = { it.isLand }, boost = { if (it.isFarm) 7 else 0 }),

        // ---------------- Commercial: data sheets with a sale/lease bar and key metrics, like the commercial property portals
        PropertyStyle(s("re_comm_sheet", "Commercial data sheet", "#0F172A", "#020617", "commercial_sheet", "condensed", "#F59E0B", "{title}", "{place}", "Arrange a site visit",
            text = "#FFFFFF"), fits = { it.isCommercial }, boost = { 7 }),
        PropertyStyle(s("re_comm_lease", "For lease", "#FFFFFF", "#F3F4F6", "commercial_sheet", "condensed", "#1D4ED8", "{kind} to let in {where}", "{place}", "Arrange a site visit"),
            tag = "For lease", fits = { it.isCommercial && it.isRent }, boost = { 9 }),
        PropertyStyle(s("re_comm_office", "Office space", "#111827", "#030712", "commercial_sheet", "bold", "#38BDF8", "Office space in {where}", "{place}", "Arrange a site visit",
            text = "#FFFFFF", look = "cool"), fits = { it.isOffice }, boost = { 8 }),
        PropertyStyle(s("re_comm_warehouse", "Warehouse & industrial", "#1C1917", "#0C0A09", "commercial_sheet", "condensed", "#FACC15", "{kind} {purpose} in {where}", "{place}",
            "Arrange a site visit", text = "#FFFFFF"), fits = { it.isWarehouse }, boost = { 8 }),
        PropertyStyle(s("re_comm_retail", "Retail & shop", "#FFFFFF", "#FDF2F8", "commercial_sheet", "rounded", "#DB2777", "Retail space in {where}", "{place}", "Arrange a site visit",
            look = "bright"), fits = { it.isRetail }, boost = { 8 }),
        PropertyStyle(s("re_comm_tenanted", "Tenanted investment", "#064E3B", "#022C22", "land_sheet", "condensed", "#34D399", "{title}", "{place}", "Request the details", text = "#FFFFFF"),
            tag = "Tenanted", fits = { it.isTenanted && !it.isRent }, boost = { 7 }),
    )

    /** Templates that fit this property, best first. */
    fun styles(p: Property): List<PropertyStyle> = ALL.filter { it.fits(p) }.withIndex().sortedBy { (i, s) -> -s.boost(p) * 10 + i }.map { it.value }

    private fun fill(template: String?, p: Property): String? = template
        ?.replace("{title}", p.title.ifBlank { "${p.kind} ${p.purposeText}" })?.replace("{kind}", p.kind)?.replace("{purpose}", p.purposeText)
        ?.replace("{where}", p.where)?.replace("{place}", p.place)?.replace("{town}", p.town)?.replace("{beds}", p.bedrooms?.toString() ?: "")
        ?.replace("{dev}", p.developmentName.ifBlank { p.title })
        ?.replace(Regex("\\s+in\\s*$"), "")?.replace(Regex("\\s{2,}"), " ")?.trim()

    /** The style with this property's words in it. */
    fun resolved(ps: PropertyStyle, p: Property): Style = ps.style.copy(headline = fill(ps.style.headline, p)?.ifBlank { p.kind }, description = fill(ps.style.description, p),
        details = fill(ps.style.details, p))

    private fun plural(n: Int, one: String) = "$n $one" + if (n == 1) "" else "s"

    /** Icons + text for the facts bar, from the listing only (numbers first, like the portals' facts bars). */
    fun specs(p: Property): List<String> = buildList {
        when {
            p.isLand -> {
                if (p.plot.isNotBlank()) add("plot|${p.plot}")
                if (p.tenure.isNotBlank()) add("title|${p.tenure.substringBefore(" (")}")
                if (p.survey.isNotBlank()) add("check|${p.survey}")
                if (p.landUse.isNotBlank()) add("home|${p.landUse}")
                if (p.hasWater) add("water|${if (p.has(p.water)) p.water.take(18) else "Borehole"}")
                if (p.has(p.electricity)) add("power|${p.electricity.take(18)}")
                if (p.has(p.road)) add("road|${p.road.take(18)}")
            }
            p.isCommercial -> {
                if (p.floorArea.isNotBlank()) add("area|${p.floorArea}")
                if (p.plot.isNotBlank()) add("plot|${p.plot}")
                p.floors?.takeIf { it > 0 }?.let { add("floors|${plural(it, "Floor")}") }
                p.parking?.takeIf { it > 0 }?.let { add("park|${plural(it, "Bay")}") }
                if (p.propertyUse.isNotBlank()) add("home|${p.propertyUse}")
            }
            p.isDevelopment -> {
                p.units?.takeIf { it > 0 }?.let { add("home|${plural(it, "Unit")}") }
                p.bedrooms?.let { add("bed|${plural(it, "Bed")}") }
                if (p.floorArea.isNotBlank()) add("area|${p.floorArea}")
                if (p.offPlan) add("key|Off-plan") else if (p.completion.isNotBlank()) add("key|${p.completion.take(20)}")
            }
            else -> {
                p.bedrooms?.let { add("bed|${plural(it, "Bed")}") }
                p.bathrooms?.let { add("bath|${plural(it, "Bath")}") }
                if (p.floorArea.isNotBlank()) add("area|${p.floorArea}")
                if (p.plot.isNotBlank()) add("plot|${p.plot}")
                p.parking?.takeIf { it > 0 }?.let { add("park|$it Parking") }
            }
        }
    }.take(6)

    /** Details table ("Label|Value") for the land, farm and commercial data sheets — every value is from the listing. */
    fun rows(p: Property): List<String> = buildList {
        fun row(label: String, v: String?) { if (v != null && p.has(v)) add("$label|${v.trim().take(40)}") }
        fun n(label: String, v: Int?, unit: String = "") { if (v != null && v > 0) add("$label|$v$unit") }
        when {
            p.isLand -> {
                row("Size", p.plot); row("Dimensions", p.dimensions); row("Land use", p.landUse); row("Tenure", p.tenure.substringBefore(" ("))
                row("Survey", p.survey); row("Road access", p.road); row("Water", p.water.ifBlank { if (p.hasBorehole) "Borehole" else "" }); row("Electricity", p.electricity)
                row("Subdivision", p.subdivision)
                if (p.isFarm) row("Improvements", p.facilities.filter { it !in listOf("Borehole") }.take(3).joinToString(", "))
            }
            p.isCommercial -> {
                row("Building size", p.floorArea); row("Land size", p.plot); row("Use", p.propertyUse); n("Floors", p.floors); n("Units", p.units)
                n("Parking", p.parking, " bays"); row("Power", p.power); row("Loading", p.loading); row("Storage", p.storage); row("Zoning", p.zoning)
                row("Tenancy", p.tenancy); row("Suitable for", p.suitableFor); row("Access", p.accessibility)
            }
            p.isDevelopment -> { n("Units", p.units); n("Bedrooms", p.bedrooms); row("Unit size", p.floorArea); row("Completion", p.completion); if (p.offPlan) add("Stage|Off-plan") }
            else -> { n("Bedrooms", p.bedrooms); n("Bathrooms", p.bathrooms); row("Floor area", p.floorArea); row("Plot", p.plot); n("Parking", p.parking); row("Furnishing", p.furnishing) }
        }
    }.take(10)

    /** Highlights from the listing's facilities and real statuses only. */
    fun features(p: Property): List<String> = buildList {
        addAll(p.facilities.map { it.trim() }.filter { it.isNotBlank() })
        if (p.furnishing.isNotBlank() && !p.furnishing.equals("Unfurnished", true)) add(p.furnishing)
        if (p.docsReviewed) add("Documents reviewed")
        if (p.verified) add("Verified seller")
    }.distinct().take(6)

    /** A complete first design for this property (best-fitting template). Portrait 4:5 like the portals' feed cards. */
    fun design(p: Property, sources: Int, ps: PropertyStyle? = null): AdDesign {
        val pick = ps ?: styles(p).first()
        val st = resolved(pick, p)
        val base = SeloAiDirector.design("Real estate", p.title, "", p.price, 0.0, p.seller, sources, p.place, st)
        return withProperty(base.copy(aspect = "4:5", scene = "original"), pick, p)
    }

    /** Apply a template to a design, keeping the seller's own edits (price, payment line, open-house date, facts, highlights). */
    fun restyle(d: AdDesign, ps: PropertyStyle, p: Property): AdDesign = withProperty(SeloAiDirector.restyle(d, resolved(ps, p)).copy(scene = "original"), ps, p, keep = d.text)

    private fun withProperty(d: AdDesign, ps: PropertyStyle, p: Property, keep: AdText? = null): AdDesign = d.copy(
        shots = d.shots.map { it.copy(scene = null) },
        text = d.text.copy(
            specs = keep?.specs?.takeIf { it.isNotEmpty() } ?: specs(p),
            features = keep?.features?.takeIf { it.isNotEmpty() } ?: features(p),
            tag = ps.tag ?: keep?.tag?.takeIf { it.isNotBlank() && ALL.none { s -> s.tag == it } } ?: "",
            // The rental deposit is a listing fact; a sale payment estimate is only ever the seller's own words.
            finance = keep?.finance ?: rentTerms(p),
            event = keep?.event ?: "",
            rows = keep?.rows?.takeIf { it.isNotEmpty() } ?: rows(p),
            price = keep?.price?.takeIf { it.isNotBlank() } ?: p.price,
            oldPrice = keep?.oldPrice?.takeIf { it.isNotBlank() } ?: p.wasPrice,
            brand = keep?.brand?.takeIf { it.isNotBlank() } ?: p.seller.take(28),
            details = keep?.details?.takeIf { it.isNotBlank() } ?: p.place.take(60),
            // the price-per-area line sits under the price on data sheets (finance is the seller's own payment line)
            offer = p.pricePer,
        ))

    fun rentTerms(p: Property): String = if (!p.isRent) "" else listOfNotNull(p.deposit.takeIf { it.isNotBlank() }?.let { "Deposit $it" },
        p.minMonths?.takeIf { it > 0 }?.let { "Min. $it months" }).joinToString(" · ")

    /** Reads the re_listing response (owner view). [money] formats minor units as a whole amount ("K1,250,000"). */
    @Suppress("UNCHECKED_CAST")
    fun fromListing(l: Map<String, Any?>, money: (Long, String) -> String): Property {
        val sp = (l["rawSpecs"] as? Map<String, Any?>).orEmpty()
        val shown = (l["specs"] as? List<Map<String, Any?>>).orEmpty().associate { it["key"].toString() to (it["value"]?.toString() ?: "") }
        fun str(k: String) = ((sp[k] as? String) ?: shown[k] ?: "").trim()
        fun int(k: String) = (sp[k] as? Number)?.toInt() ?: shown[k]?.toIntOrNull()
        fun area(vararg ks: String) = ks.firstNotNullOfOrNull { k -> shown[k]?.takeIf { it.isNotBlank() } } ?: ""
        val cur = l["currency"] as? String ?: "ZMW"
        val price = (l["priceMinor"] as? Number)?.toLong()
        val was = (l["previousPriceMinor"] as? Number)?.toLong()
        val period = when ((l["pricePeriod"] as? String)) { "MONTH" -> " / month"; "WEEK" -> " / week"; "DAY" -> " / day"; else -> "" }
        val rent = (l["rent"] as? Map<String, Any?>).orEmpty()
        val seller = (l["seller"] as? Map<String, Any?>).orEmpty()
        val badges = (seller["badges"] as? Map<String, Any?>).orEmpty()
        val category = l["category"] as? String ?: "RESIDENTIAL"
        val commercial = category == "COMMERCIAL" || category == "INDUSTRIAL"
        return Property(
            title = (l["title"] as? String).orEmpty().trim(), purpose = l["purpose"] as? String ?: "SALE", category = category,
            bedrooms = int("bedrooms"), bathrooms = int("bathrooms"),
            floorArea = if (commercial) area("buildingSize") else area("floorArea"), plot = if (commercial) area("landSize") else area("plotSize", "landArea"),
            parking = int("parking"), floors = int("floors"), furnishing = str("furnishing").ifBlank { (rent["furnishing"] as? String).orEmpty() },
            landUse = str("landUse"), tenure = str("tenure"), survey = str("survey"), units = int("units"), completion = str("completion"),
            offPlan = sp["offPlan"] == true || shown["offPlan"] == "Yes", developmentName = str("developmentName").ifBlank { (l["developmentName"] as? String).orEmpty() },
            propertyUse = str("propertyUse"), facilities = (l["facilities"] as? List<*>)?.map { it.toString() }.orEmpty(),
            price = price?.let { money(it, cur) + period } ?: "", wasPrice = was?.takeIf { price != null && it > price }?.let { money(it, cur) + period } ?: "",
            deposit = (rent["depositMinor"] as? Number)?.toLong()?.takeIf { it > 0 }?.let { money(it, cur) } ?: "", minMonths = (rent["minMonths"] as? Number)?.toInt(),
            seller = (seller["name"] as? String) ?: (seller["businessName"] as? String) ?: "",
            verified = seller["verified"] == true || badges["verified"] == true, docsReviewed = l["docsReviewed"] == true,
            suburb = (l["suburb"] as? String).orEmpty(), town = (l["town"] as? String).orEmpty(), province = (l["province"] as? String).orEmpty(),
            dimensions = str("dimensions"), road = str("roadFrontage").ifBlank { str("roadAccess") }, electricity = str("electricity"), water = str("water"),
            subdivision = str("subdivision"), zoning = str("zoning"), tenancy = str("tenancy"), loading = str("loading"), storage = str("storage"),
            power = str("electricityCapacity"), suitableFor = str("suitableFor"), accessibility = str("accessibility"),
            pricePer = pricePer(price, (sp[when { commercial -> "buildingSize"; category == "LAND" || category == "AGRICULTURAL" -> "landArea"; else -> "" }] as? Map<String, Any?>), cur, period, money))
    }

    /** "≈ K75,000 / acre" from the asking price and the listed size (land per acre or hectare, commercial per m² or ft²). */
    fun pricePer(priceMinor: Long?, area: Map<String, Any?>?, cur: String, period: String, money: (Long, String) -> String): String {
        val v = (area?.get("value") as? Number)?.toDouble() ?: return ""
        if (priceMinor == null || priceMinor <= 0 || v <= 0 || v == 1.0) return ""
        val unit = when (area["unit"]) { "acre" -> "acre"; "hectare" -> "ha"; "m2" -> "m²"; "ft2" -> "ft²"; else -> return "" }
        val per = Math.round(priceMinor / v)
        return "≈ ${money(per, cur)} / $unit" + period.replace(" / ", " per ").let { if (it.isBlank()) "" else " ${it.trim()}" }
    }
}
