package selo.Nachipa01.data.model

/** Paid blue tick (Verified Seller badge): the country's fee, my application and the tick's state (server: sellerBadge.ts). */
data class BlueTickInfo(
    val open: Boolean, val feeText: String?, val validityDays: Int, val reviewText: String, val nonRefundable: String,
    val tickOn: Boolean, val tickState: String, val tickUntilMs: Long?, val daysLeft: Int, val legacy: Boolean,
    val canEdit: Boolean, val whyNot: String?, val benefits: List<String>, val app: BlueTickApplication?,
)

data class BlueTickApplication(
    val status: String, val statusLabel: String, val cycle: Int, val entity: String?, val legalName: String, val tradingName: String,
    val idType: String, val idNumberMasked: String?, val tpin: String, val registrationNumber: String, val physicalAddress: String, val town: String,
    val email: String, val directors: List<Pair<String, Boolean>>, val licenceNotApplicable: Boolean, val licenceType: String,
    val docs: Map<String, Boolean>, val reason: String?, val paid: Boolean, val paymentFailure: String?, val reviewDueByMs: Long?, val missing: List<String>,
)

/** What the seller is saving; document photos are local Uris uploaded to kyc/{uid}/ before the call. */
data class BlueTickDraft(
    val entity: String? = null, val legalName: String? = null, val tradingName: String? = null, val idType: String? = null, val idNumber: String? = null,
    val tpin: String? = null, val registrationNumber: String? = null, val physicalAddress: String? = null, val town: String? = null, val email: String? = null,
    val licenceNotApplicable: Boolean? = null, val licenceType: String? = null,
    val docs: Map<String, android.net.Uri> = emptyMap(),
    /** name, ID number, new ID photo (null keeps the one already uploaded). Null list = directors unchanged. */
    val directors: List<Triple<String, String, android.net.Uri?>>? = null,
)
