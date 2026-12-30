package selo.Nachipa01.domain.adstudio

import org.json.JSONArray
import org.json.JSONObject

/**
 * Selo AI Ad Studio — everything about an animated ad, designed and rendered on the phone (no external services).
 * The catalogue mirrors the professional motion vocabulary (dolly, arc, orbit, crane, flames, embers, smoke…), but
 * every background, camera move, effect, transition, look, font and text layout is drawn locally by [AdRenderer].
 * A design is plain data: it previews instantly, can be saved, reopened and edited before it is finalised.
 */
data class Opt(val id: String, val label: String)

object AdCatalogue {
    val ASPECTS = listOf(Opt("9:16", "Vertical · Status, TikTok"), Opt("1:1", "Square · Feed"), Opt("4:5", "Portrait · Instagram"), Opt("16:9", "Landscape"))
    val CAMERA = listOf(Opt("dolly_in", "Dolly in"), Opt("dolly_out", "Dolly out"), Opt("push_in", "Fast push-in"), Opt("arc_left", "Arc left"), Opt("arc_right", "Arc right"),
        Opt("orbit", "Orbit"), Opt("crane_up", "Crane up"), Opt("crane_down", "Crane down"), Opt("pan_left", "Pan left"), Opt("pan_right", "Pan right"),
        Opt("float", "Floating hero"), Opt("spin", "Turntable"), Opt("handheld", "Handheld"), Opt("static", "Locked"))
    val EFFECTS = listOf(Opt("flames", "Flames"), Opt("embers", "Embers & sparks"), Opt("smoke", "Smoke"), Opt("steam", "Steam"), Opt("crumbs", "Sizzle & crumbs"),
        Opt("ingredients", "Falling ingredients"), Opt("splash", "Splash"), Opt("droplets", "Fresh droplets"), Opt("ice", "Ice & frost"), Opt("bokeh", "Bokeh lights"),
        Opt("light_leaks", "Light leaks"), Opt("lens_flare", "Lens flare"), Opt("god_rays", "Light rays & dust"), Opt("neon", "Neon glow"), Opt("confetti", "Confetti"),
        Opt("petals", "Petals"), Opt("leaves", "Leaves"), Opt("sparkle", "Sparkle"), Opt("rain", "Rain"), Opt("snow", "Snow"), Opt("bubbles", "Bubbles"))
    val SCENES = listOf(Opt("original", "My photo"), Opt("blur", "Soft blur of my photo"), Opt("studio", "White studio"), Opt("colour", "Studio colour"), Opt("gradient", "Gradient"),
        Opt("poster", "Bold brand poster"), Opt("spotlight", "Spotlight stage"), Opt("marble", "Luxury marble"), Opt("wood", "Rustic wood"), Opt("golden", "Golden hour"),
        Opt("fresh", "Fresh & cool"), Opt("nature", "Nature"), Opt("neon_night", "Neon night"), Opt("party", "Party"), Opt("sunburst", "Sunburst"), Opt("kitchen", "Warm kitchen"), Opt("shelf", "Supermarket shelf"))
    val TRANSITIONS = listOf(Opt("flash", "Flash"), Opt("fade", "Cross-fade"), Opt("dip", "Dip to black"), Opt("whip", "Whip pan"), Opt("slide_left", "Slide left"),
        Opt("slide_up", "Slide up"), Opt("wipe", "Wipe"), Opt("zoom", "Zoom through"), Opt("circle", "Circle reveal"), Opt("glitch", "Glitch"), Opt("cut", "Hard cut"))
    val LOOKS = listOf(Opt("vivid", "Vivid"), Opt("natural", "Natural"), Opt("warm", "Warm"), Opt("cool", "Cool"), Opt("cinematic", "Cinematic"), Opt("moody", "Moody"),
        Opt("bright", "Bright & airy"), Opt("vintage", "Vintage"), Opt("bw", "Black & white"))
    val LAYOUTS = listOf(Opt("poster", "Poster"), Opt("lower_third", "Lower third"), Opt("promo", "Promo burst"), Opt("minimal", "Minimal luxe"), Opt("split", "Split card"), Opt("shelf_price", "Supermarket price card"))
    /** Car-dealer layouts: specification strip, price panel, feature checklist, dealer badge. */
    val CAR_LAYOUTS = listOf(Opt("showroom", "Showroom hero"), Opt("spec_bar", "Spec bar"), Opt("dealer_sheet", "Dealer sheet"), Opt("launch", "Launch board"), Opt("price_tag", "Price tag"))
    /** Car scenes, drawn on the phone (no stock photos). */
    val CAR_SCENES = listOf(Opt("sky_city", "Sky & skyline"), Opt("showroom_floor", "Showroom floor"), Opt("hangar", "Hangar & tarmac"), Opt("road", "Open road"),
        Opt("dunes", "Dunes"), Opt("night_city", "City at night"), Opt("studio", "White studio"), Opt("spotlight", "Spotlight stage"))
    /** Icons for the specification strip (id|text). */
    val SPEC_ICONS = listOf(Opt("year", "Year"), Opt("km", "Mileage"), Opt("gear", "Gearbox"), Opt("fuel", "Fuel"), Opt("engine", "Engine"), Opt("drive", "Drivetrain"),
        Opt("seat", "Seats"), Opt("body", "Body"), Opt("colour", "Colour"), Opt("check", "Other"))
    /** Real estate layouts, in the style of the leading property portals' listing cards, galleries and agent boards. */
    val PROPERTY_LAYOUTS = listOf(Opt("listing_card", "Listing card"), Opt("gallery", "Photo gallery"), Opt("lightbox", "Lightbox"), Opt("just_listed", "Just listed"),
        Opt("open_house", "Open house"), Opt("to_let", "To let board"), Opt("luxury_estate", "Luxury estate"), Opt("land_plot", "Land & plots"),
        Opt("land_sheet", "Land data sheet"), Opt("farm_board", "Farm board"), Opt("commercial_sheet", "Commercial sheet"))
    /** Icons for a property's facts strip (id|text). */
    val PROPERTY_ICONS = listOf(Opt("bed", "Bedrooms"), Opt("bath", "Bathrooms"), Opt("area", "Floor area"), Opt("plot", "Plot / land"), Opt("park", "Parking"),
        Opt("floors", "Floors"), Opt("pool", "Pool"), Opt("title", "Title / tenure"), Opt("home", "Units / type"), Opt("key", "Completion / furnishing"),
        Opt("water", "Water"), Opt("power", "Electricity"), Opt("road", "Road access"), Opt("check", "Other"))
    val FONTS = listOf(Opt("bold", "Bold"), Opt("condensed", "Condensed"), Opt("elegant", "Elegant serif"), Opt("rounded", "Friendly"), Opt("script", "Script"), Opt("mono", "Tech"))
    val TEXT_ANIMS = listOf(Opt("rise", "Rise"), Opt("pop", "Pop"), Opt("slide", "Slide in"), Opt("fade", "Fade"), Opt("type", "Typewriter"), Opt("none", "None"))
    val COLOURS = listOf("#B3121F", "#E11D48", "#F59E0B", "#FACC15", "#16A34A", "#0D9488", "#2563EB", "#7C3AED", "#111827", "#FFFFFF")
    fun label(list: List<Opt>, id: String) = list.firstOrNull { it.id == id }?.label ?: id
}

data class AdShot(val source: Int, val camera: String = "dolly_in", val effects: List<String> = emptyList(), val scene: String? = null, val seconds: Float = 3.5f)

data class AdText(
    val brand: String = "", val headline: String = "", val description: String = "", val price: String = "", val oldPrice: String = "", val offer: String = "",
    val cta: String = "Buy now", val details: String = "", val layout: String = "poster", val font: String = "bold", val anim: String = "rise",
    val brandColour: String = "#F59E0B", val textColour: String = "#FFFFFF", val showPrice: Boolean = true, val showButton: Boolean = true,
    /** Car ads: specification strip as "icon|text" (icons from [AdCatalogue.SPEC_ICONS]). */
    val specs: List<String> = emptyList(),
    /** Car ads: feature highlights (checklist). Only what the dealer entered. */
    val features: List<String> = emptyList(),
    /** Small badge, e.g. "Certified pre-owned", "Demo vehicle", "Just arrived". */
    val tag: String = "",
    /** Finance line typed by the dealer, e.g. "From K4,500/month · 20% deposit". Never made up by Selo AI. */
    val finance: String = "",
    /** Property ads: open-house date and time typed by the seller (never made up). */
    val event: String = "",
    /** Property ads: details table as "Label|Value" (land, farm and commercial data sheets), from the listing only. */
    val rows: List<String> = emptyList(),
) {
    val isCar: Boolean get() = layout in CAR_LAYOUT_IDS
    val isProperty: Boolean get() = layout in PROPERTY_LAYOUT_IDS
    companion object {
        val CAR_LAYOUT_IDS = setOf("showroom", "spec_bar", "dealer_sheet", "launch", "price_tag")
        val PROPERTY_LAYOUT_IDS = setOf("listing_card", "gallery", "lightbox", "just_listed", "open_house", "to_let", "luxury_estate", "land_plot", "land_sheet", "farm_board", "commercial_sheet")
    }
}

data class AdDesign(
    val aspect: String = "9:16", val shots: List<AdShot> = listOf(AdShot(0)), val scene: String = "poster", val sceneColour: String = "#B3121F",
    val sceneColour2: String = "#1F0A0A", val effects: List<String> = listOf("embers"), val transition: String = "flash", val look: String = "vivid",
    val text: AdText = AdText(), val endCard: Boolean = true, val intensity: Float = 1f, val name: String = "",
) {
    val totalSeconds: Float get() = shots.sumOf { it.seconds.toDouble() }.toFloat() + if (endCard) END_CARD else 0f
    fun size(longSide: Int = 1280): Pair<Int, Int> = when (aspect) {
        "1:1" -> longSide to longSide; "4:5" -> (longSide * 4 / 5).even() to longSide; "16:9" -> longSide to (longSide * 9 / 16).even()
        else -> (longSide * 9 / 16).even() to longSide
    }
    /** Which shot is on screen at time t, the time inside it, and the transition progress (0 = none) into the next. */
    fun at(t: Float): Timeline {
        var start = 0f
        for ((i, s) in shots.withIndex()) {
            val end = start + s.seconds
            if (t < end || (i == shots.lastIndex && !endCard)) {
                val tr = TRANSITION_SEC.coerceAtMost(s.seconds / 3)
                val into = if (t > end - tr) ((t - (end - tr)) / tr).coerceIn(0f, 1f) else 0f
                val next = if (i < shots.lastIndex) i + 1 else if (endCard) -1 else i
                return Timeline(i, t - start, s.seconds, if (next != i) into else 0f, next)
            }
            start = end
        }
        return Timeline(-1, t - start, END_CARD, 0f, -1)
    }
    fun toJson(): JSONObject = JSONObject().apply {
        put("aspect", aspect); put("scene", scene); put("sceneColour", sceneColour); put("sceneColour2", sceneColour2); put("effects", JSONArray(effects))
        put("transition", transition); put("look", look); put("endCard", endCard); put("intensity", intensity.toDouble()); put("name", name)
        put("shots", JSONArray(shots.map { s -> JSONObject().put("source", s.source).put("camera", s.camera).put("effects", JSONArray(s.effects)).put("scene", s.scene ?: JSONObject.NULL).put("seconds", s.seconds.toDouble()) }))
        put("text", JSONObject().apply { with(text) { put("brand", brand); put("headline", headline); put("description", description); put("price", price); put("oldPrice", oldPrice); put("offer", offer)
            put("cta", cta); put("details", details); put("layout", layout); put("font", font); put("anim", anim); put("brandColour", brandColour); put("textColour", textColour)
            put("showPrice", showPrice); put("showButton", showButton); put("specs", JSONArray(specs)); put("features", JSONArray(features)); put("tag", tag); put("finance", finance); put("event", event); put("rows", JSONArray(rows)) } })
    }

    companion object {
        const val END_CARD = 2.2f
        const val TRANSITION_SEC = 0.55f
        private fun Int.even() = this - this % 2
        private fun JSONArray?.strings() = (0 until (this?.length() ?: 0)).map { this!!.getString(it) }
        fun fromJson(j: JSONObject): AdDesign {
            val t = j.optJSONObject("text") ?: JSONObject()
            val shots = j.optJSONArray("shots")?.let { a -> (0 until a.length()).map { i -> a.getJSONObject(i).let { s ->
                AdShot(s.optInt("source"), s.optString("camera", "dolly_in"), s.optJSONArray("effects").strings(), s.optString("scene").takeIf { it.isNotBlank() && it != "null" }, s.optDouble("seconds", 3.5).toFloat()) } } }
            return AdDesign(j.optString("aspect", "9:16"), shots?.takeIf { it.isNotEmpty() } ?: listOf(AdShot(0)), j.optString("scene", "poster"), j.optString("sceneColour", "#B3121F"),
                j.optString("sceneColour2", "#1F0A0A"), j.optJSONArray("effects").strings(), j.optString("transition", "flash"), j.optString("look", "vivid"),
                AdText(t.optString("brand"), t.optString("headline"), t.optString("description"), t.optString("price"), t.optString("oldPrice"), t.optString("offer"), t.optString("cta", "Buy now"),
                    t.optString("details"), t.optString("layout", "poster"), t.optString("font", "bold"), t.optString("anim", "rise"), t.optString("brandColour", "#F59E0B"),
                    t.optString("textColour", "#FFFFFF"), t.optBoolean("showPrice", true), t.optBoolean("showButton", true),
                    t.optJSONArray("specs").strings(), t.optJSONArray("features").strings(), t.optString("tag"), t.optString("finance"), t.optString("event"), t.optJSONArray("rows").strings()),
                j.optBoolean("endCard", true), j.optDouble("intensity", 1.0).toFloat(), j.optString("name"))
        }
    }
}

data class Timeline(val shot: Int, val local: Float, val length: Float, val transition: Float, val next: Int)

/**
 * Selo AI (local): art direction from the product's category, title and price — no network. Produces a full design and
 * a set of distinct styles to try. Copy is written from the listing so text is always about the real product.
 */
object SeloAiDirector {
    data class Style(val id: String, val label: String, val scene: String, val c1: String, val c2: String, val effects: List<String>, val cameras: List<String>,
                     val transition: String, val look: String, val layout: String, val font: String, val brandColour: String,
                     /** Promo templates also set the copy (null = keep the seller's own text). */
                     val headline: String? = null, val description: String? = null, val details: String? = null, val cta: String? = null,
                     val textColour: String? = null, val anim: String? = null)

    /** Promo templates (buy-one-get-one, day deal, menu board). Unbranded; also served by motion_localDesign.
     *  Only the deal templates name a deal, and the studio warns if the listing doesn't have it ([AdTruth]). */
    private val PROMO = listOf(
        Style("bogo_black_friday", "Black Friday · BOGO", "spotlight", "#2B2B2E", "#0B0B0C", listOf("god_rays", "sparkle"), listOf("push_in", "dolly_in", "arc_left"), "flash", "cinematic", "poster", "condensed", "#FACC15",
            headline = "Buy one, get one free", details = "Black Friday", cta = "Order now", anim = "pop"),
        Style("day_bogo", "Day deal · Buy 1 Get 1", "spotlight", "#141414", "#000000", listOf("embers"), listOf("dolly_in", "float"), "dip", "moody", "poster", "condensed", "#FFFFFF",
            headline = "Buy 1 Get 1 Free", details = "Order on SeloNaChipa", cta = "Order now"),
        Style("saving_spree", "Bold deal poster", "poster", "#B3121F", "#1A0505", listOf("sparkle", "confetti"), listOf("push_in", "float", "arc_right"), "flash", "vivid", "promo", "bold", "#FFFFFF",
            details = "Order on SeloNaChipa", cta = "Order now", anim = "pop"),
        Style("combo_sunset", "Sunset poster", "gradient", "#6D28D9", "#F97316", listOf("bubbles", "sparkle"), listOf("float", "dolly_in"), "zoom", "vivid", "poster", "rounded", "#FACC15",
            details = "Order on SeloNaChipa", cta = "Order now", anim = "pop"),
        Style("menu_board", "Menu board", "studio", "#FFF7ED", "#FDE68A", listOf("light_leaks"), listOf("dolly_in", "pan_left", "pan_right", "push_in"), "slide_left", "bright", "split", "bold", "#B3121F",
            headline = "What's your favourite?", description = "Tell us in the comments", details = "", cta = "Order now", textColour = "#111827", anim = "slide"))
    /** Building & hardware: size/price-list poster and a "new stock · limited offer" product hero. Unbranded; also served by motion_localDesign. */
    private val HARDWARE = listOf(
        Style("price_list", "Price list · Sizes", "gradient", "#1E3A8A", "#0B1B45", listOf("god_rays"), listOf("push_in", "pan_left", "pan_right", "dolly_in"), "slide_up", "vivid", "poster", "condensed", "#FFFFFF",
            details = "Ask us about sizes and delivery", cta = "Order now", anim = "slide"),
        Style("new_stock_offer", "Product hero", "studio", "#F1F5F9", "#94A3B8", listOf("light_leaks"), listOf("dolly_in", "orbit", "crane_down"), "wipe", "natural", "lower_third", "bold", "#B3121F",
            details = "Ask us about delivery", cta = "Buy now", textColour = "#FFFFFF"))

    private val FOOD = listOf(
        Style("fiery", "Fiery & crispy", "poster", "#B3121F", "#2A0606", listOf("flames", "embers"), listOf("push_in", "arc_left", "dolly_in"), "flash", "vivid", "poster", "bold", "#FACC15"),
        Style("steamy", "Fresh off the grill", "kitchen", "#7C2D12", "#1C0A05", listOf("steam", "crumbs"), listOf("dolly_in", "crane_down"), "whip", "warm", "lower_third", "condensed", "#F59E0B"),
        Style("tasty_pop", "Tasty pop", "sunburst", "#F59E0B", "#B45309", listOf("ingredients", "sparkle"), listOf("float", "spin"), "zoom", "vivid", "promo", "rounded", "#B3121F"))
    private val COLD = listOf(
        Style("frosty", "Frosty & fresh", "fresh", "#0EA5E9", "#0C4A6E", listOf("ice", "droplets"), listOf("float", "dolly_in"), "flash", "cool", "poster", "bold", "#FFFFFF"),
        Style("splash", "Splash", "gradient", "#2563EB", "#7C3AED", listOf("splash", "bubbles"), listOf("push_in", "arc_right"), "whip", "vivid", "promo", "rounded", "#FACC15"),
        Style("sweet", "Sweet treat", "party", "#EC4899", "#7C3AED", listOf("sparkle", "confetti"), listOf("spin", "float"), "circle", "bright", "poster", "rounded", "#FFFFFF"))
    private val BEAUTY = listOf(
        Style("glow", "Soft glow", "marble", "#F5F5F4", "#E7E5E4", listOf("sparkle", "light_leaks"), listOf("orbit", "dolly_in"), "fade", "bright", "minimal", "elegant", "#B45309"),
        Style("bloom", "In bloom", "gradient", "#F9A8D4", "#FDE68A", listOf("petals", "bokeh"), listOf("float", "arc_left"), "fade", "warm", "minimal", "script", "#BE185D"),
        Style("luxe", "Luxe night", "spotlight", "#1C1917", "#000000", listOf("god_rays", "sparkle"), listOf("orbit", "crane_down"), "dip", "cinematic", "minimal", "elegant", "#D4AF37"))
    private val TECH = listOf(
        Style("neon", "Neon", "neon_night", "#0F172A", "#020617", listOf("neon", "lens_flare"), listOf("orbit", "push_in"), "glitch", "cinematic", "split", "mono", "#22D3EE"),
        Style("launch", "Product launch", "spotlight", "#111827", "#000000", listOf("god_rays", "lens_flare"), listOf("crane_up", "spin"), "flash", "moody", "poster", "condensed", "#2563EB"),
        Style("clean", "Clean studio", "studio", "#FFFFFF", "#E5E7EB", listOf("light_leaks"), listOf("orbit", "dolly_in"), "wipe", "natural", "lower_third", "bold", "#111827"))
    private val FASHION = listOf(
        Style("editorial", "Editorial", "gradient", "#F5F5F4", "#A8A29E", listOf("light_leaks"), listOf("pan_left", "dolly_out"), "whip", "cinematic", "minimal", "elegant", "#111827"),
        Style("street", "Street", "neon_night", "#18181B", "#3F3F46", listOf("bokeh", "lens_flare"), listOf("handheld", "arc_right"), "glitch", "moody", "split", "condensed", "#FACC15"),
        Style("sale", "Big sale", "poster", "#E11D48", "#4C0519", listOf("confetti", "sparkle"), listOf("push_in", "float"), "flash", "vivid", "promo", "bold", "#FACC15"))
    private val FARM = listOf(
        Style("harvest", "Fresh harvest", "nature", "#15803D", "#052E16", listOf("leaves", "droplets"), listOf("crane_down", "dolly_in"), "fade", "warm", "lower_third", "condensed", "#FACC15"),
        Style("golden", "Golden hour", "golden", "#F59E0B", "#7C2D12", listOf("god_rays", "bokeh"), listOf("dolly_out", "pan_right"), "fade", "warm", "poster", "bold", "#FFFFFF"),
        Style("market", "Market day", "wood", "#92400E", "#451A03", listOf("ingredients"), listOf("handheld", "push_in"), "whip", "vivid", "promo", "rounded", "#FACC15"))
    /** Supermarket price cards: the product on a clean shelf card, a big price card with raised currency and cents, the name below. */
    private val SHELF = listOf(
        Style("shelf_price", "Supermarket price card", "shelf", "#FFFFFF", "#FDE2E2", listOf("sparkle"), listOf("dolly_in", "float", "push_in"), "flash", "bright", "shelf_price", "bold", "#D7192A",
            textColour = "#111827", cta = "Buy now", anim = "pop"),
        Style("shelf_price_gold", "Price card · Gold", "shelf", "#FFFFFF", "#FEF3C7", listOf("sparkle"), listOf("float", "dolly_in"), "flash", "bright", "shelf_price", "bold", "#FACC15",
            textColour = "#111827", cta = "Buy now", anim = "pop"))
    private val GENERAL = listOf(
        Style("hero", "Hero product", "spotlight", "#111827", "#000000", listOf("god_rays", "sparkle"), listOf("dolly_in", "orbit"), "flash", "cinematic", "poster", "bold", "#F59E0B"),
        Style("deal", "Hot deal", "poster", "#B3121F", "#2A0606", listOf("confetti", "embers"), listOf("push_in", "float"), "flash", "vivid", "promo", "bold", "#FACC15"),
        Style("clean", "Clean studio", "studio", "#FFFFFF", "#E5E7EB", listOf("light_leaks"), listOf("orbit", "dolly_in"), "fade", "natural", "lower_third", "bold", "#B3121F"))

    /**
     * Template families: every advert is built from the family that fits the seller and the item, and the seller can switch
     * family in the editor. Car dealers and real estate never see restaurant or promo templates unless they choose them.
     */
    enum class Family(val label: String, val noun: String) { GENERAL("General products", "general product"), FOOD("Restaurants & food", "restaurant & food"),
        CAR("Car dealers", "car dealer"), PROPERTY("Real estate", "real estate"), FASHION("Fashion", "fashion") }

    /**
     * Fashion Creation Studio templates (15). Built from the renderer's existing scenes, layouts and fonts; the product
     * photo is shown as it is (no colour changes), so an advert never misrepresents the item.
     */
    val FASHION_TEMPLATES = listOf(
        Style("fx_premium_catalogue", "Premium fashion catalogue", "studio", "#FFFFFF", "#E7E5E4", listOf("light_leaks"), listOf("dolly_in", "orbit"), "fade", "natural", "minimal", "elegant", "#111827", textColour = "#111827"),
        Style("fx_luxury", "Luxury collection", "spotlight", "#1C1917", "#000000", listOf("god_rays", "sparkle"), listOf("orbit", "crane_down"), "dip", "cinematic", "minimal", "elegant", "#D4AF37"),
        Style("fx_mens", "Men's collection", "gradient", "#1F2937", "#0B1220", listOf("lens_flare"), listOf("pan_left", "dolly_in"), "wipe", "moody", "split", "condensed", "#60A5FA", details = "Men's collection"),
        Style("fx_womens", "Women's collection", "gradient", "#FCE7F3", "#F5D0FE", listOf("petals", "bokeh"), listOf("float", "arc_left"), "fade", "warm", "minimal", "script", "#BE185D", textColour = "#3B0A2A", details = "Women's collection"),
        Style("fx_kids", "Children's catalogue", "party", "#38BDF8", "#A78BFA", listOf("confetti", "bubbles"), listOf("float", "spin"), "circle", "bright", "poster", "rounded", "#FACC15", details = "For little ones"),
        Style("fx_baby", "Baby clothing collection", "gradient", "#E0F2FE", "#FCE7F3", listOf("bubbles", "sparkle"), listOf("float", "dolly_in"), "fade", "bright", "minimal", "rounded", "#0EA5E9", textColour = "#0F172A", details = "For little ones"),
        Style("fx_sneakers", "Sneakers & footwear showcase", "neon_night", "#0F172A", "#020617", listOf("neon", "lens_flare"), listOf("orbit", "push_in"), "glitch", "cinematic", "split", "condensed", "#22D3EE"),
        Style("fx_office", "Formal & office wear", "marble", "#F5F5F4", "#D6D3D1", listOf("light_leaks"), listOf("dolly_in", "pan_right"), "wipe", "natural", "lower_third", "elegant", "#1E3A8A", textColour = "#111827", details = "Office ready"),
        Style("fx_street", "Casual & streetwear", "neon_night", "#18181B", "#3F3F46", listOf("bokeh", "lens_flare"), listOf("handheld", "arc_right"), "glitch", "moody", "split", "condensed", "#FACC15"),
        Style("fx_active", "Sportswear & activewear", "gradient", "#16A34A", "#052E16", listOf("splash", "lens_flare"), listOf("push_in", "arc_left"), "whip", "vivid", "poster", "bold", "#FACC15", details = "Move freely"),
        Style("fx_african", "Traditional & African fashion", "golden", "#B45309", "#451A03", listOf("god_rays", "bokeh"), listOf("dolly_out", "pan_right"), "fade", "warm", "poster", "bold", "#FACC15", details = "African style"),
        Style("fx_occasion", "Wedding & special occasion", "spotlight", "#FFF7ED", "#FDE68A", listOf("sparkle", "petals"), listOf("crane_down", "orbit"), "dip", "bright", "minimal", "script", "#B45309", textColour = "#3F2A0A", details = "For your special day"),
        Style("fx_seasonal", "Seasonal promotion", "sunburst", "#F97316", "#B91C1C", listOf("leaves", "sparkle"), listOf("float", "push_in"), "zoom", "vivid", "promo", "bold", "#FFFFFF", details = "This season"),
        Style("fx_sale", "Fashion sale & discount", "poster", "#E11D48", "#4C0519", listOf("confetti", "sparkle"), listOf("push_in", "float"), "flash", "vivid", "promo", "bold", "#FACC15", headline = "Fashion sale", cta = "Shop now", anim = "pop"),
        Style("fx_sets", "Matching outfits & sets", "studio", "#F1F5F9", "#CBD5E1", listOf("light_leaks"), listOf("pan_left", "pan_right"), "slide_left", "natural", "split", "bold", "#7C3AED", textColour = "#111827", details = "Complete the look"))
    private val FASHION_RX = Regex("fashion|cloth|dress|skirt|blouse|shirt|t-shirt|tee\\b|top\\b|trouser|pants|jeans|denim|shorts|jacket|coat|hoodie|sweater|suit\\b|tracksuit|legging|lingerie|underwear|pyjama|swimwear|uniform|chitenge|kitenge|sneaker|shoe|sandal|slipper|boot|heels|loafer|handbag|backpack|wallet|belt|\\bcap\\b|\\bhat\\b|sunglasses|watch|jewel|necklace|earring|scarf|socks|romper|onesie|baby wear")
    private val CAR_RX = Regex("vehicle|\\bcars?\\b|motor ?vehicle|bakkie|\\bsuv\\b|pick-?up|hatchback|sedan|toyota|nissan|honda|mazda|bmw|mercedes|isuzu|ford ranger|hilux|land cruiser|prado|fortuner|bumper|tyres?|car parts?|spare parts?")
    private val PROPERTY_RX = Regex("real estate|property|propert|house for|apartment|\\bflat\\b|townhouse|bedroom|\\bplot\\b|\\bland\\b|\\bfarm for|office space|warehouse to|to let|for rent")
    private val FOOD_RX = Regex("fast food|food|chicken|burger|pizza|chips|grill|braai|meat|sausage|nshima|salad|bread|cake|snack|restaurant|ice cream|ice-cream|frozen|juice|drink|soda|smoothie|yogh?urt|milkshake|beer|meal|takeaway|bakery")

    /**
     * Which family an item starts in. The item itself decides first (a car is a car); otherwise the seller profile it is
     * posted from (CAR, PROPERTY), a restaurant seller, then food words; everything else is a general product.
     */
    fun familyOf(category: String, title: String, sellerProfile: String? = null, restaurant: Boolean = false): Family {
        val c = "$category $title".lowercase()
        return when {
            CAR_RX.containsMatchIn(c) -> Family.CAR
            PROPERTY_RX.containsMatchIn(c) -> Family.PROPERTY
            sellerProfile == "CAR" -> Family.CAR
            sellerProfile == "PROPERTY" -> Family.PROPERTY
            restaurant || FOOD_RX.containsMatchIn(c) -> Family.FOOD
            category.equals("Fashion", true) || FASHION_RX.containsMatchIn(c) -> Family.FASHION
            else -> Family.GENERAL
        }
    }

    /** The family's templates, the best fit for this item first. Never mixes families. */
    fun familyStyles(f: Family, category: String, title: String, disabled: Set<String> = emptySet()): List<Style> = familyAll(f, category, title).let { all ->
        all.filter { it.id !in disabled }.ifEmpty { all } // the back office can switch templates off, but never all of them
    }
    private fun familyAll(f: Family, category: String, title: String): List<Style> = when (f) {
        Family.CAR -> CarAdDirector.ALL.filter { it.fits(CarAdDirector.Car(model = title)) }.map { CarAdDirector.resolved(it, CarAdDirector.Car(model = title)) }
        Family.PROPERTY -> PropertyAdDirector.ALL.filter { it.fits(PropertyAdDirector.Property(title = title)) }.map { PropertyAdDirector.resolved(it, PropertyAdDirector.Property(title = title)) }
        Family.FOOD -> {
            val cold = Regex("ice cream|ice-cream|frozen|juice|drink|soda|water|smoothie|yogh?urt|milkshake|chill|beer").containsMatchIn("$category $title".lowercase())
            (if (cold) COLD + FOOD + PROMO else FOOD + PROMO + COLD).distinctBy { it.id }
        }
        Family.GENERAL -> {
            val first = styles(category, title).filter { s -> GENERAL_ALL.any { it.id == s.id } }
            (first + GENERAL_ALL).distinctBy { it.id }
        }
        Family.FASHION -> fashionFirst(title) + FASHION_TEMPLATES.filter { it.id != fashionFirst(title).first().id }
    }

    /** The template that fits the item best goes first (shoes → sneaker showcase, baby → baby collection…). */
    private fun fashionFirst(title: String): List<Style> {
        val t = title.lowercase()
        val id = when {
            Regex("sneaker|trainer|running shoe|sports shoe").containsMatchIn(t) -> "fx_sneakers"
            Regex("baby|infant|newborn|romper|onesie").containsMatchIn(t) -> "fx_baby"
            Regex("kid|child|boy|girl|school").containsMatchIn(t) -> "fx_kids"
            Regex("wedding|bridal|gown|occasion").containsMatchIn(t) -> "fx_occasion"
            Regex("chitenge|kitenge|traditional|african|ankara").containsMatchIn(t) -> "fx_african"
            Regex("suit|office|formal|blazer").containsMatchIn(t) -> "fx_office"
            Regex("sport|gym|track|active|jersey").containsMatchIn(t) -> "fx_active"
            Regex("set|matching|outfit").containsMatchIn(t) -> "fx_sets"
            Regex("\\bmen'?s\\b|\\bmen\\b").containsMatchIn(t) -> "fx_mens"
            Regex("women|ladies|dress|skirt|blouse").containsMatchIn(t) -> "fx_womens"
            else -> "fx_premium_catalogue"
        }
        return listOf(FASHION_TEMPLATES.first { it.id == id })
    }
    private val GENERAL_ALL get() = GENERAL + SHELF + TECH + FASHION + BEAUTY + FARM + HARDWARE

    fun styles(category: String, title: String): List<Style> {
        val c = "$category $title".lowercase()
        return when {
            Regex("vehicle|\\bcars?\\b|motor ?vehicle|bakkie|\\bsuv\\b|pick-?up|hatchback|sedan|toyota|nissan|honda|mazda|bmw|mercedes|isuzu|ford ranger|hilux|land cruiser|prado|fortuner").containsMatchIn(c) ->
                CarAdDirector.ALL.filter { it.fits(CarAdDirector.Car(model = title)) }.map { CarAdDirector.resolved(it, CarAdDirector.Car(model = title)) }
            Regex("real estate|property|propert|house for|apartment|\\bflat\\b|townhouse|bedroom|\\bplot\\b|\\bland\\b|\\bfarm for|office space|warehouse to|to let|for rent").containsMatchIn(c) ->
                PropertyAdDirector.ALL.filter { it.fits(PropertyAdDirector.Property(title = title)) }.map { PropertyAdDirector.resolved(it, PropertyAdDirector.Property(title = title)) }
            Regex("grocer|supermarket|cooking oil|\\boil\\b|cereal|corn ?flakes|sugar|\\brice\\b|mealie|flour|pasta|spaghetti|soap|detergent|washing powder|toiletr|household|tissue|nappies|diapers|margarine|peanut butter|jam|tea bags|coffee").containsMatchIn(c) -> SHELF + GENERAL
            Regex("ice cream|ice-cream|frozen|juice|drink|soda|water|smoothie|yogh?urt|milkshake|chill|beer").containsMatchIn(c) -> COLD + PROMO
            Regex("fast food|food|chicken|burger|pizza|chips|grill|braai|meat|sausage|nshima|salad|bread|cake|snack|restaurant").containsMatchIn(c) -> FOOD + PROMO
            Regex("hardware|building|construction|nail|cement|roof|pipe|liner|tank|plumb|tool|paint|timber|steel|iron sheet|brick|tile|fenc").containsMatchIn(c) -> HARDWARE + GENERAL.first()
            Regex("beauty|cosmetic|perfume|skin|hair|nail|salon|lotion|make ?up").containsMatchIn(c) -> BEAUTY
            Regex("electronic|phone|laptop|tv|speaker|headphone|gadget|charger|tech|computer").containsMatchIn(c) -> TECH
            Regex("fashion|cloth|shoe|dress|shirt|bag|chitenge|jewel|watch").containsMatchIn(c) -> FASHION
            Regex("fresh produce|grocer|agric|farm|vegetable|fruit|tomato|maize|seed|fertil|chicken feed").containsMatchIn(c) -> FARM
            else -> GENERAL
        }
    }

    /** A complete design for the product, in the given style (first style by default). */
    fun design(category: String, title: String, description: String, priceK: String, offerPct: Double, brand: String, sources: Int, location: String, style: Style? = null,
               family: Family? = null): AdDesign {
        val s = style ?: (family?.let { familyStyles(it, category, title).firstOrNull() } ?: styles(category, title).first())
        val n = sources.coerceIn(1, 4)
        val secs = if (n == 1) 6f else (9f / n).coerceIn(2.8f, 4.5f)
        return AdDesign(scene = s.scene, sceneColour = s.c1, sceneColour2 = s.c2, effects = s.effects, transition = s.transition, look = s.look,
            shots = (0 until n).map { i -> AdShot(i, s.cameras[i % s.cameras.size], seconds = secs) }, name = s.label,
            text = AdText(brand = brand.take(28), headline = s.headline ?: headline(title, category), description = s.description ?: shortDescription(description, title), price = priceK,
                oldPrice = if (offerPct > 0) oldPrice(priceK, offerPct) else "", offer = if (offerPct > 0) "-${offerPct.toInt()}%" else "",
                cta = s.cta ?: cta(category), details = s.details ?: location.take(60), layout = s.layout, font = s.font, anim = s.anim ?: "rise", brandColour = s.brandColour,
                textColour = s.textColour ?: if (s.scene in listOf("studio", "marble") || s.c1 == "#FFFFFF" || s.c1 == "#F5F5F4") "#111827" else "#FFFFFF"))
    }

    /** Apply a style to an existing design, keeping the seller's own text and shots. */
    fun restyle(d: AdDesign, s: Style) = d.copy(scene = s.scene, sceneColour = s.c1, sceneColour2 = s.c2, effects = s.effects, transition = s.transition, look = s.look, name = s.label,
        shots = d.shots.mapIndexed { i, sh -> sh.copy(camera = s.cameras[i % s.cameras.size], effects = emptyList(), scene = null) },
        text = d.text.copy(layout = s.layout, font = s.font, brandColour = s.brandColour,
            textColour = s.textColour ?: if (s.scene in listOf("studio", "marble") || s.c1 == "#FFFFFF" || s.c1 == "#F5F5F4") "#111827" else "#FFFFFF",
            headline = s.headline ?: d.text.headline, description = s.description ?: d.text.description, details = s.details ?: d.text.details,
            cta = s.cta ?: d.text.cta, anim = s.anim ?: d.text.anim))

    /** Short, punchy headline (max ~3 words) from the title. */
    fun headline(title: String, category: String): String {
        val words = title.replace(Regex("[^\\p{L}\\p{N} &'-]"), " ").split(Regex("\\s+")).filter { it.length > 1 }
        val skip = setOf("for", "with", "and", "the", "of", "a", "in", "on", "fresh", "new", "brand", "sale", "selling", "available")
        val core = words.filter { it.lowercase() !in skip }.take(3)
        return (if (core.isEmpty()) category.ifBlank { "Fresh deal" } else core.joinToString(" ")).take(26)
    }
    fun shortDescription(description: String, title: String): String {
        val first = description.split(Regex("(?<=[.!?])\\s+")).firstOrNull()?.trim().orEmpty()
        return (first.ifBlank { title }).take(90)
    }
    fun cta(category: String) = when {
        Regex("food|restaurant|chicken|pizza|burger", RegexOption.IGNORE_CASE).containsMatchIn(category) -> "Order now"
        Regex("service", RegexOption.IGNORE_CASE).containsMatchIn(category) -> "Book now"
        else -> "Buy now"
    }
    private fun oldPrice(priceK: String, offerPct: Double): String {
        val v = priceK.filter { it.isDigit() || it == '.' }.toDoubleOrNull() ?: return ""
        return "K%,.0f".format(v / (1 - offerPct / 100))
    }
}

/** Checks an advert's words against the listing: a deal, price cut or promise buyers can hold the seller to must be real. */
object AdTruth {
    private class Claim(val rx: Regex, val backed: Regex)
    private fun rx(p: String) = Regex(p, RegexOption.IGNORE_CASE)
    private val CLAIMS = listOf(
        Claim(rx("\\b(buy (one|1)[ ,]+get (one|1)( free)?|bogo|2 for 1)\\b"), rx("buy (one|1)|bogo|2 for 1")),
        Claim(rx("\\bblack friday\\b"), rx("black friday")),
        Claim(rx("\\b(free (delivery|shipping|installation|gift|drinks?|samples?)|same[- ]day delivery)\\b"), rx("free|same[- ]day")),
        Claim(rx("\\b((fashion |big |on )sale|half[- ]price|clearance|\\d{1,2} ?% off|limited offer|today only)\\b"), rx("sale|half[- ]price|clearance|% ?off|limited|today only|offer")),
        Claim(rx("\\b(warranty|guarantee[ds]?|genuine|authentic|certified)\\b"), rx("warranty|guarantee|genuine|authentic|original|certified")),
        Claim(rx("\\bwhile stocks? lasts?\\b"), rx("stocks? lasts?")))

    /** The words in the ad that the listing doesn't back up. [discounted]: the listing itself has a lower price now. */
    fun unbacked(t: AdText, listing: String, discounted: Boolean): List<String> {
        val ad = listOf(t.headline, t.description, t.details, t.tag).joinToString(" . ")
        val said = listing + if (discounted) " sale % off offer" else ""
        val out = CLAIMS.mapNotNull { c -> c.rx.find(ad)?.value?.takeIf { !c.backed.containsMatchIn(said) } }.toMutableList()
        if (!discounted && t.showPrice && t.oldPrice.isNotBlank()) out += "Was ${t.oldPrice}"
        if (!discounted && t.offer.any { it.isDigit() } && !said.contains(t.offer.filter { it.isDigit() } + "%")) out += t.offer
        return out.distinct()
    }
}
