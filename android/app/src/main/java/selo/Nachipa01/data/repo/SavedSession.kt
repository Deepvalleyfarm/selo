package selo.Nachipa01.data.repo

import android.content.Context
import org.json.JSONObject
import selo.Nachipa01.data.model.AccountStatus
import selo.Nachipa01.data.model.Role
import selo.Nachipa01.data.model.SessionUser

/**
 * A copy of the signed-in person's profile in private storage, so the right home screen can open at once. It never signs
 * anyone in: it is read only for the account Firebase says is signed in, and the server checks every action as before.
 */
class SavedSession(ctx: Context) {
    private val prefs by lazy { ctx.getSharedPreferences("selo_session", Context.MODE_PRIVATE) }

    fun save(u: SessionUser) = prefs.edit().remove("out").putString("v", JSONObject().put("uid", u.uid).put("role", u.role.name).put("firstName", u.firstName).put("fullName", u.fullName)
        .put("msisdn", u.msisdn).put("status", u.status.name).put("area", u.area).put("storeName", u.storeName).put("photoUrl", u.photoUrl).put("bannerUrl", u.bannerUrl)
        .put("vehicle", u.vehicle).put("memberSince", u.memberSince).put("countryCode", u.countryCode).put("currency", u.currency).toString()).apply()

    fun load(uid: String): SessionUser? = runCatching {
        val o = JSONObject(prefs.getString("v", null) ?: return null)
        if (o.getString("uid") != uid) return null
        SessionUser(uid = uid, role = Role.valueOf(o.getString("role")), firstName = o.getString("firstName"), fullName = o.getString("fullName"), msisdn = o.getString("msisdn"),
            status = AccountStatus.valueOf(o.getString("status")), area = o.optString("area"), storeName = o.optString("storeName"),
            photoUrl = o.optString("photoUrl").ifBlank { null }, bannerUrl = o.optString("bannerUrl").ifBlank { null }, vehicle = o.optString("vehicle"),
            memberSince = o.optString("memberSince"), countryCode = o.getString("countryCode"), currency = o.getString("currency"))
    }.getOrNull()

    fun clear() = prefs.edit().clear().putBoolean("out", true).apply()

    /** This phone was last seen signed out, so log in can open without waiting for Firebase (which is still asked, right after). */
    val signedOut get() = prefs.getBoolean("out", false)
}
