package selo.Nachipa01.domain

/**
 * Selo AI on the phone: a first listing draft from the offline image labels (ML Kit) and the seller's own words, used
 * whenever cloud auto-fill isn't available — so sellers always get a head start and never see a service error.
 */
object LocalDraft {
    data class Draft(val title: String, val description: String, val category: String, val tags: List<String>)

    private val GENERIC = setOf("product", "food", "dish", "cuisine", "ingredient", "tableware", "room", "pattern", "material", "font", "event", "fun", "close-up", "still life")

    fun from(labels: List<Pair<String, Float>>, category: String?, prompt: String?): Draft {
        val names = labels.sortedByDescending { it.second }.map { it.first.trim() }.filter { it.isNotBlank() }
        val specific = names.filter { it.lowercase() !in GENERIC }
        val said = prompt?.trim().orEmpty()
        val cat = category ?: Taxonomy.fromLabels(labels) ?: "Other"
        val title = when {
            said.length in 3..60 -> said.replaceFirstChar { it.uppercase() }
            specific.isNotEmpty() -> specific.take(2).joinToString(" & ") { it.replaceFirstChar { c -> c.uppercase() } }
            else -> cat
        }.take(60)
        val what = title.lowercase()
        val description = when (cat) {
            "Fast food" -> "Freshly made $what, prepared to order. Order now for delivery or collection — hot, tasty and ready when you are."
            "Fresh produce", "Groceries" -> "Fresh $what, carefully selected and well kept. Order today for quick delivery across town."
            "Electronics", "Phones & accessories" -> "$title in good working order, tested before sale. Ask any questions in chat — delivery available."
            "Fashion" -> "Stylish $what, ready to wear. Message for sizes and colours — delivery available."
            "Beauty" -> "Quality $what for your beauty routine. Order now and get it delivered to your door."
            else -> "$title available now. Message the seller for details — delivery available."
        }
        return Draft(title, description, cat, specific.take(5).map { it.lowercase() })
    }
}
