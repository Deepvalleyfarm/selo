package selo.Nachipa01.data.model

/** Something that has to be finished before the account can be deleted. */
data class DeletionBlocker(val title: String, val detail: String, val count: Int)

/** account_deletion { action: "check" }: what the Delete account screen shows before asking for the PIN. */
data class DeletionCheck(
    val blockers: List<DeletionBlocker> = emptyList(),
    val balanceNgwee: Long = 0,
    /** There is money left, but less than the smallest withdrawal. */
    val smallBalance: Boolean = false,
    val creditsNgwee: Long = 0,
    /** Asked for on the website without the PIN: deleted on this day unless the owner keeps the account. */
    val scheduledForMs: Long? = null,
    val retainDays: Int = 365,
)

sealed interface DeletionResult {
    data object Deleted : DeletionResult
    data class Blocked(val blockers: List<DeletionBlocker>) : DeletionResult
    data class SmallBalance(val balanceNgwee: Long) : DeletionResult
}

fun deletionBlockers(v: Any?): List<DeletionBlocker> = (v as? List<*>).orEmpty().mapNotNull { b ->
    (b as? Map<*, *>)?.let { DeletionBlocker(it["title"] as? String ?: return@let null, it["detail"] as? String ?: "", (it["count"] as? Number)?.toInt() ?: 1) }
}
