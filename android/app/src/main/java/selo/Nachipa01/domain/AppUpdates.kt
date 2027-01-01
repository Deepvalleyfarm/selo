package selo.Nachipa01.domain

/**
 * App updates: the decisions, with no Android or Play code in them (tested in AppUpdatesTest).
 *
 * Two independent controls:
 *  - Google Play in-app updates: offered by Play when a newer version is on the person's track.
 *  - platformConfig/appVersion in Firestore: versions below `minVersionCode` can't be used any more; versions below
 *    `immediateBelow` get Play's full-screen update. `latestVersionCode` is the newest version people can actually get.
 *
 * Anything missing, wrong or unreadable means "no limit": a bad setting must never lock everyone out.
 */
data class UpdatePolicy(val minVersionCode: Long = 0, val immediateBelow: Long = 0, val message: String? = null) {
    companion object {
        val NONE = UpdatePolicy()

        fun from(m: Map<String, Any?>?): UpdatePolicy {
            if (m == null) return NONE
            val latest = version(m["latestVersionCode"]) ?: return NONE
            // Asking for a version nobody can download yet would lock people out with no way forward, so it's ignored.
            fun limit(key: String) = version(m[key])?.takeIf { it <= latest } ?: 0L
            return UpdatePolicy(limit("minVersionCode"), limit("immediateBelow"), (m["message"] as? String)?.trim()?.take(300)?.ifEmpty { null })
        }

        /** Whole positive numbers only; text, fractions and anything else count as not set. */
        private fun version(v: Any?): Long? = when (v) {
            is Long -> v
            is Int -> v.toLong()
            is Double -> v.toLong().takeIf { it.toDouble() == v }
            else -> null
        }?.takeIf { it in 1..MAX_VERSION_CODE }

        private const val MAX_VERSION_CODE = 2_100_000_000L // Google Play's highest versionCode
    }

    fun blocks(installed: Long): Boolean = installed > 0 && installed < minVersionCode
}

enum class PlayUpdateMode { NONE, FLEXIBLE, IMMEDIATE }

/** What Play reported, reduced to what the decision needs. */
data class PlayUpdate(val available: Boolean, val versionCode: Int, val priority: Int, val flexibleAllowed: Boolean, val immediateAllowed: Boolean)

object AppUpdates {
    const val PLAY_PAGE = "https://play.google.com/store/apps/details?id=selo.Nachipa01"
    const val PLAY_APP = "market://details?id=selo.Nachipa01"
    /** Someone who said "not now" to a normal update isn't asked about the same version again for this long. */
    const val ASK_AGAIN_MS = 3 * 86_400_000L
    /** inAppUpdatePriority (0–5) set on the release through the Play Developer API. */
    private const val CRITICAL_PRIORITY = 4

    fun mode(installed: Long, p: PlayUpdate, policy: UpdatePolicy, askedVersion: Int, askedAtMs: Long, nowMs: Long): PlayUpdateMode {
        if (!p.available || p.versionCode <= installed) return PlayUpdateMode.NONE
        val critical = p.priority >= CRITICAL_PRIORITY || installed < policy.immediateBelow || policy.blocks(installed)
        if (critical && p.immediateAllowed) return PlayUpdateMode.IMMEDIATE
        if (!p.flexibleAllowed) return PlayUpdateMode.NONE
        val askedRecently = askedVersion == p.versionCode && nowMs - askedAtMs in 0 until ASK_AGAIN_MS
        return if (askedRecently && !critical) PlayUpdateMode.NONE else PlayUpdateMode.FLEXIBLE
    }
}
