package selo.Nachipa01.data.repo

/** Demo answers for ads_api (same shapes as the server), so the Ad Studio screens can be tried without a backend. */
object DemoAds {
    fun answer(name: String, data: Map<String, Any?>): Map<String, Any?> = when (name) {
        "fashionPreview_get" -> mapOf("colours" to listOf("Black", "Red", "Navy"), "sizes" to listOf("S", "M", "L", "XL"), "shownSize" to "M",
            "variantMedia" to emptyMap<String, Any?>(), "hasPhoto" to true, "hasVideo" to false, "jobs" to emptyList<Any>())
        "colourways_start" -> mapOf("jobId" to "demo-colourway")
        "colourways_status" -> mapOf("id" to "demo-colourway", "status" to "ready", "colours" to listOf(
            mapOf("colour" to "Red", "status" to "ready", "imageUrl" to "https://res.cloudinary.com/demo/image/upload/e_gen_recolor:prompt_shirt;to-color_C1121F/docs/shirt.jpg", "videoUrl" to null),
            mapOf("colour" to "Navy", "status" to "ready", "imageUrl" to "https://res.cloudinary.com/demo/image/upload/e_gen_recolor:prompt_shirt;to-color_1B2A4A/docs/shirt.jpg", "videoUrl" to null)))
        "fit_save" -> mapOf("ok" to true, "shownSize" to data["shownSize"])
        else -> mapOf("ok" to true)
    }
}
