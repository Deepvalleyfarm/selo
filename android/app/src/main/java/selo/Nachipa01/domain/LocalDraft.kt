package selo.Nachipa01.domain

/**
 * Selo AI on the phone: a first listing draft from the offline image labels (ML Kit) and the seller's own words, used
 * whenever cloud auto-fill isn't available — so sellers always get a head start and never see a service error. It says only
 * what it knows: never that something is tested, fresh, delivered or in good order.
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
        val description = when (cat) {
            "Fast food" -> "$title. See the photo for how it's served, and message us to order."
            "Fresh produce", "Groceries" -> "$title. See the photo, and message us about quantity and pack size."
            "Electronics", "Phones & accessories" -> "$title. See the photos for its condition, and ask us about the model and specifications."
            "Fashion" -> "$title. See the photos for the colour and style, and message us for sizes."
            "Beauty" -> "$title. See the photo, and message us about the size and how to use it."
            else -> "$title. See the photos, and message us for details."
        }
        return Draft(title, description, cat, specific.take(5).map { it.lowercase() })
    }
}
