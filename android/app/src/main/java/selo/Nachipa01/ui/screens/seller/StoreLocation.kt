package selo.Nachipa01.ui.screens.seller

import android.content.Context
import selo.Nachipa01.ui.ListingForm

/**
 * The seller's shop location from their last listing (area or market, stand number, landmark), kept on the phone so
 * the next listing is pre-filled. The server also keeps it on the seller's profile.
 */
object StoreLocation {
    private fun prefs(ctx: Context, uid: String?) = ctx.getSharedPreferences("store_location_${uid ?: "anon"}", Context.MODE_PRIVATE)
    fun applyTo(ctx: Context, uid: String?, f: ListingForm): ListingForm {
        val p = prefs(ctx, uid)
        return f.copy(province = p.getString("province", null)?.ifBlank { null } ?: f.province, district = p.getString("district", null)?.ifBlank { null } ?: f.district,
            area = f.area.ifBlank { p.getString("area", "") ?: "" }, standNo = f.standNo.ifBlank { p.getString("standNo", "") ?: "" },
            location = f.location.ifBlank { p.getString("landmark", "") ?: "" }, road = f.road.ifBlank { p.getString("road", "") ?: "" },
            shopPinned = f.shopPinned || p.getBoolean("pinned", false))
    }
    fun save(ctx: Context, uid: String?, f: ListingForm) {
        prefs(ctx, uid).edit().putString("province", f.province).putString("district", f.district).putString("area", f.area)
            .putString("standNo", f.standNo).putString("landmark", f.location).putString("road", f.road).putBoolean("pinned", f.shopPinned).apply()
    }
    /** "Kabwata Market, Stand 14, Lusaka" */
    fun label(f: ListingForm) = listOfNotNull(f.area.trim().ifBlank { null }, f.standNo.trim().ifBlank { null }?.let { if (it.first().isDigit()) "Stand $it" else it },
        f.district.trim().ifBlank { null }).joinToString(", ")
}
