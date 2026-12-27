package selo.Nachipa01.domain

import kotlin.math.abs
import kotlin.math.roundToInt

/**
 * Colour and size previews on the phone (same rules as functions/src/fashion/preview.ts).
 * A colour shows its own photos/video when the seller added them (or approved an AI colour preview, which stays labelled);
 * a size is compared with the size the photos show: from the seller's chart when it has numbers, otherwise by size order.
 */
data class PreviewImage(val url: String, val cutoutUrl: String?, val ai: Boolean)
data class PreviewVideo(val url: String, val posterUrl: String?, val ai: Boolean)
data class ColourMedia(val colour: String, val images: List<PreviewImage>, val video: PreviewVideo?)

data class FitComparison(val shownSize: String?, val selectedSize: String, val steps: Int?, val scale: Float, val approximate: Boolean,
                         val measureName: String?, val diffCm: Double?, val label: String)

data class BuyerPreview(val images: List<PreviewImage>, val video: PreviewVideo?, val colourShown: String?, val aiColour: Boolean, val fit: FitComparison?)

object FashionPreview {
    fun colourKey(c: String): String = java.text.Normalizer.normalize(c.lowercase(), java.text.Normalizer.Form.NFKD)
        .replace(Regex("[^a-z0-9]+"), "-").trim('-').take(40).ifBlank { "any" }

    @Suppress("UNCHECKED_CAST")
    fun parse(raw: Any?): Map<String, ColourMedia> = (raw as? Map<String, Any?>).orEmpty().mapNotNull { (k, v) ->
        val m = v as? Map<String, Any?> ?: return@mapNotNull null
        val images = (m["images"] as? List<*>).orEmpty().mapNotNull { (it as? Map<String, Any?>)?.let { i ->
            (i["url"] as? String)?.let { u -> PreviewImage(u, i["cutoutUrl"] as? String, i["source"] == "AI") } } }
        val video = (m["video"] as? Map<String, Any?>)?.let { vv -> (vv["url"] as? String)?.let { PreviewVideo(it, vv["posterUrl"] as? String, vv["source"] == "AI") } }
        k to ColourMedia(m["colour"] as? String ?: k, images, video)
    }.toMap()

    /** Midpoint of a chart value: "96", "96-101", "96–101 cm". */
    fun measureOf(v: String?): Double? {
        val nums = Regex("""\d+(\.\d+)?""").findAll((v ?: "").replace(",", ".")).map { it.value.toDouble() }.filter { it > 0 && it < 400 }.toList()
        return when { nums.isEmpty() -> null; nums.size >= 2 -> (nums[0] + nums[1]) / 2; else -> nums[0] }
    }

    private val ORDER = listOf("chest", "bust", "waist", "hips", "hip", "length", "foot", "foot length", "shoulder", "inseam")
    private fun ord(n: Int) = when (n) { 1 -> "one size"; 2 -> "two sizes"; else -> "$n sizes" }
    private fun fmt(d: Double) = if (d % 1.0 == 0.0) d.toInt().toString() else ((d * 10).roundToInt() / 10.0).toString()

    fun fitComparison(shown: String?, sel: String, sizes: List<String>, chart: List<SizeChartRow>, footCm: Map<String, Double> = emptyMap()): FitComparison {
        val sh = shown?.trim()?.ifBlank { null }
        if (sh == null || sel == "One size") return FitComparison(sh, sel, null, 1f, true, null, null,
            if (sel == "One size") "One size" else "Size $sel · the seller hasn't said which size the photos show")
        if (sh.equals(sel, true)) return FitComparison(sh, sel, 0, 1f, false, null, null, "Size $sel · the size shown in the photos")
        val i = sizes.indexOfFirst { it.equals(sel, true) }; val j = sizes.indexOfFirst { it.equals(sh, true) }
        val steps = if (i >= 0 && j >= 0) i - j else null
        val ra = chart.firstOrNull { it.size.equals(sh, true) }; val rb = chart.firstOrNull { it.size.equals(sel, true) }
        var m: Triple<String, Double, Double>? = null
        if (ra != null && rb != null) {
            val keys = (ra.measurements.keys + rb.measurements.keys).distinct().sortedBy { k -> ORDER.indexOf(k.lowercase()).let { if (it < 0) 99 else it } }
            for (k in keys) { val a = measureOf(ra.measurements[k]); val b = measureOf(rb.measurements[k]); if (a != null && b != null) { m = Triple(k, a, b); break } }
        }
        if (m == null) { val a = footCm[sh]; val b = footCm[sel]; if (a != null && b != null) m = Triple("foot length", a, b) }
        val dir = { n: Int -> if (n > 0) "up from" else "down from" }
        if (m != null) {
            val scale = (m.third / m.second).coerceIn(0.7, 1.4).toFloat()
            val diff = ((m.third - m.second) * 10).roundToInt() / 10.0
            val rel = if (steps != null && steps != 0) "${ord(abs(steps))} ${dir(steps)} the $sh in the photos" else "compared with the $sh in the photos"
            val cm = if (diff == 0.0) "the same ${m.first}" else "${fmt(abs(diff))} cm ${if (diff > 0) "more" else "less"} at the ${m.first.lowercase()}"
            return FitComparison(sh, sel, steps, scale, false, m.first, diff, "Size $sel · $rel · $cm")
        }
        if (steps == null) return FitComparison(sh, sel, null, 1f, true, null, null, "Size $sel · the photos show $sh")
        val scale = (1 + 0.04f * steps).coerceIn(0.8f, 1.3f)
        return FitComparison(sh, sel, steps, scale, true, null, null, "Size $sel · ${ord(abs(steps))} ${dir(steps)} the $sh in the photos (approximate)")
    }

    fun buyerPreview(photos: List<String>, videoUrl: String?, media: Map<String, ColourMedia>, info: FashionInfo?, colour: String?, size: String?,
                     sizes: List<String>, footCm: Map<String, Double> = emptyMap()): BuyerPreview {
        val cm = colour?.let { media[colourKey(it)] }
        val own = cm != null && (cm.images.isNotEmpty() || cm.video != null)
        return BuyerPreview(
            images = if (own && cm!!.images.isNotEmpty()) cm.images else photos.map { PreviewImage(it, null, false) },
            video = if (own) cm!!.video else videoUrl?.let { PreviewVideo(it, null, false) },
            colourShown = if (own) colour else null,
            aiColour = own && (cm!!.images.any { it.ai } || cm.video?.ai == true),
            fit = size?.let { fitComparison(info?.shownSize, it, sizes, info?.sizeChart.orEmpty(), footCm) })
    }
}
