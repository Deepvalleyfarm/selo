package selo.Nachipa01.domain.adstudio

import selo.Nachipa01.domain.adstudio.SeloAiDirector.Style

/**
 * Selo AI for car dealers: templates in the style of the world's leading car sellers' adverts (showroom heroes, online
 * stock pages with a specification bar, dealer stock sheets, certified pre-owned boards, price tags), filled only from
 * the dealer's own car details. Nothing is invented: finance lines appear only when the dealer types them, "price drop"
 * only when the car has a "was" price, "low mileage" only under 50 000 km.
 */
object CarAdDirector {
    /** The car, as the dealer listed it. Blank or null = not provided. */
    data class Car(
        val year: Int? = null, val make: String = "", val model: String = "", val trim: String = "", val body: String = "", val transmission: String = "",
        val fuel: String = "", val engineCc: Int? = null, val mileageKm: Long? = null, val drivetrain: String = "", val colour: String = "", val condition: String = "",
        val previousOwners: Int? = null, val serviceHistory: String = "", val warranty: String = "", val customs: String = "", val registration: String = "",
        val price: String = "", val wasPrice: String = "", val dealer: String = "", val town: String = "", val verifiedDealer: Boolean = false,
    ) {
        val name get() = listOf(make, model).filter { it.isNotBlank() }.joinToString(" ")
        val fullName get() = listOfNotNull(year?.toString(), make.ifBlank { null }, model.ifBlank { null }, trim.ifBlank { null }).joinToString(" ")
        val isBakkie get() = Regex("pick-?up|bakkie|double cab|single cab|utility", RegexOption.IGNORE_CASE).containsMatchIn("$body $model $trim")
        val isSuv get() = Regex("suv|4x4|crossover|off-?road", RegexOption.IGNORE_CASE).containsMatchIn("$body $drivetrain")
        val isOffRoad get() = Regex("4x4|4wd|awd", RegexOption.IGNORE_CASE).containsMatchIn("$drivetrain $trim")
        val isElectric get() = Regex("electric|hybrid", RegexOption.IGNORE_CASE).containsMatchIn(fuel)
        val isNew get() = condition.equals("Brand new", true)
        val isLowMileage get() = mileageKm != null && mileageKm in 1..49_999 && !isNew
        val isSporty get() = Regex("coup|convertible|sport|gti|amg|\\bm\\d|rs\\d|type r|gr ", RegexOption.IGNORE_CASE).containsMatchIn("$body $model $trim")
        val isLuxury get() = Regex("mercedes|bmw|audi|lexus|porsche|range rover|land rover|jaguar|volvo|maserati|bentley", RegexOption.IGNORE_CASE).containsMatchIn(make)
    }

    /** A car template: a [Style] plus a badge, with {year} {make} {model} {name} {full} in the copy. */
    data class CarStyle(val style: Style, val tag: String? = null, val fits: (Car) -> Boolean = { true }, val boost: (Car) -> Int = { 0 })

    private fun s(id: String, label: String, scene: String, c1: String, c2: String, fx: List<String>, cams: List<String>, tr: String, look: String, layout: String, font: String, accent: String,
                  head: String, desc: String? = null, cta: String = "Enquire now", text: String = "#FFFFFF", anim: String = "rise", details: String? = null) =
        Style(id, label, scene, c1, c2, fx, cams, tr, look, layout, font, accent, headline = head, description = desc, details = details, cta = cta, textColour = text, anim = anim)

    val ALL: List<CarStyle> = listOf(
        CarStyle(s("car_sky_hero", "Showroom sky hero", "sky_city", "#3E78B8", "#4B5360", listOf("light_leaks"), listOf("dolly_in", "arc_left", "float"), "fade", "natural", "showroom", "bold", "#B3121F",
            "Begin your next journey", "{full}")),
        CarStyle(s("car_stock_page", "Online stock page", "studio", "#FFFFFF", "#E5E7EB", emptyList(), listOf("dolly_in", "pan_left", "orbit"), "slide_left", "natural", "spec_bar", "bold", "#1D4ED8",
            "{full}", null, "Start my order", text = "#111827", anim = "fade")),
        CarStyle(s("car_dealer_gold", "Dealer sheet · Gold", "spotlight", "#1C1917", "#0A0A0A", listOf("god_rays"), listOf("dolly_in", "pan_right"), "wipe", "cinematic", "dealer_sheet", "condensed", "#EAB308",
            "{year} {make}", "{model} {trim}", "Call now")),
        CarStyle(s("car_dealer_white", "Dealer sheet · Clean", "studio", "#FFFFFF", "#E5E7EB", emptyList(), listOf("dolly_in", "orbit"), "wipe", "bright", "dealer_sheet", "condensed", "#B3121F",
            "{year} {make}", "{model} {trim}", "Call now", text = "#111827")),
        CarStyle(s("car_certified", "Certified pre-owned", "showroom_floor", "#2A2F36", "#15181C", listOf("lens_flare"), listOf("crane_down", "dolly_in", "arc_right"), "dip", "cinematic", "launch", "condensed", "#E5E7EB",
            "Drive a certified {make}", "{full}"), tag = "Certified pre-owned", fits = { !it.isNew }),
        CarStyle(s("car_festive", "Festive season drive", "night_city", "#1E3A8A", "#070B1A", listOf("bokeh", "sparkle"), listOf("dolly_in", "float"), "fade", "cinematic", "launch", "condensed", "#F59E0B",
            "This season, drive home a {make}", "{full}")),
        CarStyle(s("car_hangar", "Hangar & tarmac", "hangar", "#6B7280", "#57534E", emptyList(), listOf("dolly_out", "pan_left", "arc_left"), "whip", "natural", "showroom", "condensed", "#B3121F",
            "Built for every road", "{full}"), boost = { if (it.isSuv || it.isBakkie) 2 else 0 }),
        CarStyle(s("car_offroad", "Off-road ready", "dunes", "#F7C77B", "#A9682C", listOf("god_rays"), listOf("crane_up", "arc_right", "handheld"), "whip", "warm", "launch", "condensed", "#F97316",
            "Go further", "{full}"), boost = { if (it.isOffRoad || it.isSuv) 3 else 0 }),
        CarStyle(s("car_workhorse", "Workhorse bakkie", "road", "#F59E0B", "#1F2937", emptyList(), listOf("push_in", "pan_right"), "whip", "vivid", "price_tag", "condensed", "#FACC15",
            "Work hard. Drive tough.", "{full}"), boost = { if (it.isBakkie) 4 else -1 }),
        CarStyle(s("car_family", "Family SUV", "sky_city", "#3E78B8", "#4B5360", listOf("light_leaks"), listOf("orbit", "dolly_in"), "fade", "bright", "spec_bar", "rounded", "#0D9488",
            "Room for everyone", "{full}", text = "#FFFFFF"), boost = { if (it.isSuv) 2 else 0 }),
        CarStyle(s("car_luxury", "Luxury night", "spotlight", "#111111", "#000000", listOf("god_rays", "sparkle"), listOf("orbit", "crane_down"), "dip", "cinematic", "showroom", "elegant", "#D4AF37",
            "Pure presence", "{full}", "Book a viewing"), boost = { if (it.isLuxury) 4 else 0 }),
        CarStyle(s("car_sport", "Sport launch", "road", "#7C3AED", "#0B1020", listOf("lens_flare"), listOf("push_in", "arc_left", "handheld"), "glitch", "moody", "launch", "condensed", "#22D3EE",
            "Unleash the {model}", "{full}", "Book a test drive"), boost = { if (it.isSporty) 4 else 0 }),
        CarStyle(s("car_just_arrived", "Just arrived", "showroom_floor", "#2A2F36", "#15181C", listOf("sparkle"), listOf("dolly_in", "float"), "flash", "vivid", "price_tag", "bold", "#B3121F",
            "Fresh on the floor", "{full}"), tag = "Just arrived"),
        CarStyle(s("car_price_drop", "Price drop", "poster", "#B3121F", "#2A0606", listOf("confetti"), listOf("push_in", "float"), "flash", "vivid", "price_tag", "bold", "#FACC15",
            "Price drop", "{full}", "Grab it now", anim = "pop"), tag = "Now reduced", fits = { it.wasPrice.isNotBlank() }, boost = { 3 }),
        CarStyle(s("car_weekend", "Weekend deal", "sunburst", "#F59E0B", "#B45309", listOf("sparkle"), listOf("float", "push_in"), "zoom", "vivid", "price_tag", "bold", "#111827",
            "Weekend special", "{full}", "Visit us", text = "#111827", anim = "pop")),
        CarStyle(s("car_eco", "Hybrid & electric", "studio", "#F0FDF4", "#BBF7D0", listOf("light_leaks"), listOf("orbit", "dolly_in"), "fade", "bright", "spec_bar", "rounded", "#16A34A",
            "Drive cleaner", "{full}", text = "#14532D"), fits = { it.isElectric }, boost = { 4 }),
        CarStyle(s("car_low_km", "Low mileage", "studio", "#FFFFFF", "#E5E7EB", emptyList(), listOf("dolly_in", "pan_left"), "wipe", "bright", "dealer_sheet", "condensed", "#0EA5E9",
            "{year} {make}", "{model} {trim}", "Call now", text = "#111827"), tag = "Low mileage", fits = { it.isLowMileage }, boost = { 2 }),
        CarStyle(s("car_brand_new", "Brand new", "showroom_floor", "#2A2F36", "#15181C", listOf("god_rays", "lens_flare"), listOf("crane_down", "orbit"), "flash", "cinematic", "showroom", "condensed", "#FFFFFF",
            "The all-new {model}", "{year} {make}", "Book a test drive"), tag = "Brand new", fits = { it.isNew }, boost = { 4 }),
        CarStyle(s("car_first_car", "First car", "gradient", "#2563EB", "#7C3AED", listOf("bokeh"), listOf("float", "dolly_in"), "zoom", "vivid", "price_tag", "rounded", "#FACC15",
            "Your first car starts here", "{full}")),
        CarStyle(s("car_city_night", "City nights", "night_city", "#1E3A8A", "#070B1A", listOf("bokeh", "lens_flare"), listOf("pan_left", "dolly_in"), "fade", "cinematic", "spec_bar", "bold", "#60A5FA",
            "{make} {model}", "{year} · {town}")),
        CarStyle(s("car_open_road", "Open road", "road", "#F97316", "#1E293B", listOf("light_leaks"), listOf("push_in", "pan_right"), "whip", "warm", "showroom", "condensed", "#F97316",
            "Made for the open road", "{full}")),
    )

    /** Templates that fit this car, best first. */
    fun styles(car: Car): List<CarStyle> = ALL.filter { it.fits(car) }.withIndex().sortedBy { (i, s) -> -s.boost(car) * 10 + i }.map { it.value }

    private fun fill(template: String?, car: Car): String? = template?.replace("{year}", car.year?.toString() ?: "")?.replace("{make}", car.make)?.replace("{model}", car.model)
        ?.replace("{trim}", car.trim)?.replace("{name}", car.name)?.replace("{full}", car.fullName)?.replace("{town}", car.town)
        ?.replace(Regex("\\s*·\\s*$"), "")?.replace(Regex("^\\s*·\\s*"), "")?.replace(Regex("\\s{2,}"), " ")?.trim()

    /** The style with this car's words in it. */
    fun resolved(cs: CarStyle, car: Car): Style = cs.style.copy(headline = fill(cs.style.headline, car)?.ifBlank { car.name }, description = fill(cs.style.description, car),
        details = fill(cs.style.details, car))

    /** Icons + text for the specification strip, from the dealer's details only. */
    fun specs(car: Car): List<String> = buildList {
        car.year?.let { add("year|$it") }
        car.mileageKm?.let { add("km|${"%,d".format(it)} km") }
        if (car.transmission.isNotBlank()) add("gear|${car.transmission}")
        if (car.fuel.isNotBlank()) add("fuel|${car.fuel}")
        car.engineCc?.takeIf { it > 0 && !car.fuel.equals("Electric", true) }?.let { add("engine|${"%.1f".format(it / 1000.0)} L") }
        if (car.drivetrain.isNotBlank()) add("drive|${car.drivetrain}")
        if (car.body.isNotBlank()) add("body|${car.body}")
        if (car.colour.isNotBlank()) add("colour|${car.colour}")
    }

    /** Feature highlights, only from what the dealer recorded. */
    fun features(car: Car): List<String> = buildList {
        if (car.isNew) add("Brand new")
        car.previousOwners?.takeIf { it in 1..2 }?.let { add(if (it == 1) "One previous owner" else "Two previous owners") }
        if (Regex("full", RegexOption.IGNORE_CASE).containsMatchIn(car.serviceHistory)) add("Full service history")
        else if (car.serviceHistory.isNotBlank() && !Regex("^(none|no|unknown)", RegexOption.IGNORE_CASE).containsMatchIn(car.serviceHistory)) add("Service history available")
        if (car.warranty.isNotBlank() && !Regex("^(none|no)", RegexOption.IGNORE_CASE).containsMatchIn(car.warranty)) add("Warranty: ${car.warranty.take(30)}")
        if (Regex("clear|paid|duty", RegexOption.IGNORE_CASE).containsMatchIn(car.customs)) add("Customs cleared")
        if (Regex("^registered|^yes", RegexOption.IGNORE_CASE).containsMatchIn(car.registration)) add("Registered")
        if (car.transmission.isNotBlank()) add("${car.transmission} gearbox")
        if (car.drivetrain.isNotBlank()) add(car.drivetrain)
        if (car.verifiedDealer) add("Verified dealer")
    }.distinct().take(6)

    /** A complete first design for this car (best-fitting template). */
    fun design(car: Car, sources: Int, cs: CarStyle? = null): AdDesign {
        val pick = cs ?: styles(car).first()
        val st = resolved(pick, car)
        val base = SeloAiDirector.design("Vehicles", car.fullName, "", car.price, 0.0, car.dealer, sources, car.town, st)
        return withCar(base.copy(aspect = "4:5"), pick, car)
    }

    /** Apply a car template to a design, keeping the dealer's own edits to price, finance and highlights. */
    fun restyle(d: AdDesign, cs: CarStyle, car: Car): AdDesign = withCar(SeloAiDirector.restyle(d, resolved(cs, car)), cs, car, keep = d.text)

    private fun withCar(d: AdDesign, cs: CarStyle, car: Car, keep: AdText? = null): AdDesign = d.copy(text = d.text.copy(
        specs = keep?.specs?.takeIf { it.isNotEmpty() } ?: specs(car),
        features = keep?.features?.takeIf { it.isNotEmpty() } ?: features(car),
        tag = cs.tag ?: keep?.tag?.takeIf { it.isNotBlank() && ALL.none { s -> s.tag == it } } ?: "",
        finance = keep?.finance ?: "",
        price = keep?.price?.takeIf { it.isNotBlank() } ?: car.price,
        oldPrice = keep?.oldPrice?.takeIf { it.isNotBlank() } ?: car.wasPrice,
        offer = "",
        brand = keep?.brand?.takeIf { it.isNotBlank() } ?: car.dealer.take(28),
        details = cs.style.details?.let { fill(it, car) } ?: keep?.details?.takeIf { it.isNotBlank() } ?: car.town.take(60),
    ))

    /** Reads the auto_vehicle response (owner view). */
    @Suppress("UNCHECKED_CAST")
    fun fromVehicle(v: Map<String, Any?>, money: (Long, String) -> String): Car {
        val sp = v["specs"] as? Map<String, Any?> ?: emptyMap()
        fun str(k: String) = (sp[k] as? String)?.trim().orEmpty()
        fun num(k: String) = (sp[k] as? Number)?.toLong()
        val cur = v["currency"] as? String ?: "ZMW"
        val price = (v["priceMinor"] as? Number)?.toLong()
        val was = (v["originalMinor"] as? Number)?.toLong()
        val dealer = v["dealer"] as? Map<String, Any?> ?: emptyMap()
        return Car(num("year")?.toInt(), str("make"), str("model"), str("trim"), str("body"), str("transmission"), str("fuel"), num("engineCc")?.toInt(), num("mileageKm"),
            str("drivetrain"), str("colour"), str("condition"), num("previousOwners")?.toInt(), str("serviceHistory"), str("warranty"), str("customs"), str("registration"),
            price?.let { money(it, cur) } ?: "", was?.takeIf { price != null && it > price }?.let { money(it, cur) } ?: "",
            (dealer["name"] as? String) ?: (dealer["businessName"] as? String) ?: (v["dealerName"] as? String) ?: "",
            listOf(v["town"] as? String, v["province"] as? String).filterNotNull().filter { it.isNotBlank() }.joinToString(", "),
            dealer["verified"] == true || v["dealerVerified"] == true)
    }
}
