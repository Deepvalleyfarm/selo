package selo.Nachipa01.domain

import java.net.URI
import java.net.URLDecoder

/**
 * Growth Network invitation picked up before sign-up: a code from an invitation link (App Link /g/{code}) or the Play
 * install referrer (gref = server click token, gcode = code). Kept on the phone until the account is created; the
 * server decides the sponsor (the app only passes these along).
 */
object GrowthAttribution {
    private val CODE = Regex("^[A-Z0-9]{6,16}$")
    private val TOKEN = Regex("^[A-Za-z0-9_-]{10,40}$")
    @Volatile var code: String? = null
    @Volatile var token: String? = null
    @Volatile var deviceId: String? = null
    var persist: (String?, String?) -> Unit = { _, _ -> }

    fun set(code: String?, token: String?) {
        val c = code?.uppercase()?.takeIf { CODE.matches(it) }
        val t = token?.takeIf { TOKEN.matches(it) }
        if (c == null && t == null) return
        if (c != null) this.code = c
        if (t != null) this.token = t
        persist(this.code, this.token)
    }
    fun clear() { code = null; token = null; persist(null, null) }

    /** https://mabala-f2d65.web.app/g/SNABC234 → SNABC234; a partner link /p/PZM7KQ3XD → PZM7KQ3XD (the server tells them apart). */
    fun codeFromUrl(url: String?): String? {
        val u = runCatching { URI(url ?: return null) }.getOrNull() ?: return null
        val segs = (u.rawPath ?: "").split("/").filter { it.isNotEmpty() }
        return if (u.scheme == "https" && (segs.firstOrNull() == "g" || segs.firstOrNull() == "p")) segs.getOrNull(1)?.uppercase()?.takeIf { CODE.matches(it) } else null
    }

    /** Play install referrer "gref=…&gcode=…" → (code, token) */
    fun fromReferrer(ref: String?): Pair<String?, String?> {
        val q = ref.orEmpty().split("&").mapNotNull { kv -> val i = kv.indexOf('='); if (i <= 0) null else kv.substring(0, i) to runCatching { URLDecoder.decode(kv.substring(i + 1), "UTF-8") }.getOrDefault("") }.toMap()
        return q["gcode"]?.uppercase()?.takeIf { CODE.matches(it) } to q["gref"]?.takeIf { TOKEN.matches(it) }
    }
}
