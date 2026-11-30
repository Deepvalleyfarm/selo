package selo.Nachipa01.domain

import java.net.URI
import java.net.URLDecoder

/**
 * A shared listing link waiting to be acted on — kept on the phone so it survives log in, sign-up (OTP, wizard) and the
 * app being closed. buy = the link was a WhatsApp "Buy now" link: open checkout for this listing, not just the listing.
 *  - https://mabala-f2d65.web.app/l/{id}?buy=1&s={shareId}  (App Link)
 *  - selonachipa://listing/{id}?buy=1&s={shareId}           (intent link from the web page)
 *  - Play install referrer "listing={id}&s={shareId}&buy=1" (installed from the web page)
 */
data class PendingLink(val listingId: String, val shareId: String?, val buy: Boolean, val at: Long) {
    fun encode() = listOf(listingId, shareId ?: "", if (buy) "1" else "0", at.toString()).joinToString("|")
    fun fresh(now: Long = System.currentTimeMillis()) = now - at < MAX_AGE_MS

    companion object {
        const val MAX_AGE_MS = 24 * 60 * 60 * 1000L
        private val ID = Regex("^[\\w-]{2,80}$")
        private val SHARE = Regex("^[A-Za-z0-9_-]{6,40}$")

        fun decode(s: String?): PendingLink? = s?.split("|")?.takeIf { it.size == 4 }?.let { p ->
            val at = p[3].toLongOrNull() ?: return null
            if (!ID.matches(p[0])) null else PendingLink(p[0], p[1].takeIf { SHARE.matches(it) }, p[2] == "1", at)
        }

        fun fromUrl(url: String?, now: Long = System.currentTimeMillis()): PendingLink? {
            val u = runCatching { URI(url ?: return null) }.getOrNull() ?: return null
            val segs = (u.rawPath ?: "").split("/").filter { it.isNotEmpty() }
            val id = when {
                u.scheme == "selonachipa" && u.host == "listing" -> segs.firstOrNull()
                u.scheme == "https" && segs.firstOrNull() == "l" -> segs.getOrNull(1)
                else -> null
            }?.takeIf { ID.matches(it) } ?: return null
            val q = query(u.rawQuery)
            return PendingLink(id, q["s"]?.takeIf { SHARE.matches(it) }, q["buy"] == "1", now)
        }

        /** Play Install Referrer string written by the web page's Play Store link. */
        fun fromReferrer(ref: String?, now: Long = System.currentTimeMillis()): PendingLink? {
            val q = query(ref)
            val id = q["listing"]?.takeIf { ID.matches(it) } ?: return null
            return PendingLink(id, q["s"]?.takeIf { SHARE.matches(it) }, q["buy"] == "1", now)
        }

        private fun query(raw: String?): Map<String, String> = raw.orEmpty().split("&").mapNotNull { kv ->
            val i = kv.indexOf('='); if (i <= 0) null else kv.substring(0, i) to URLDecoder.decode(kv.substring(i + 1), "UTF-8")
        }.toMap()
    }
}
