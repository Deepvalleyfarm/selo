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

    /** The confirmed shop pin (from "Use where I am now"), remembered for sending parcels from the shop. */
    fun savePin(ctx: Context, uid: String?, lat: Double, lng: Double, directions: String?) {
        prefs(ctx, uid).edit().putString("pinLat", lat.toString()).putString("pinLng", lng.toString()).putString("directions", directions).putBoolean("pinned", true).apply()
    }
    fun shopPlace(ctx: Context, uid: String?): selo.Nachipa01.data.model.Place? {
        val p = prefs(ctx, uid)
        val lat = p.getString("pinLat", null)?.toDoubleOrNull() ?: return null; val lng = p.getString("pinLng", null)?.toDoubleOrNull() ?: return null
        val c = selo.Nachipa01.domain.Cities.cityOf(lat, lng)
        val area = p.getString("area", "") ?: ""; val stand = p.getString("standNo", "") ?: ""
        return selo.Nachipa01.data.model.Place("shop", listOf(area, stand.let { if (it.isNotBlank() && it.first().isDigit()) "Stand $it" else it }).filter { it.isNotBlank() }.joinToString(", ").ifBlank { "My shop" },
            p.getString("directions", null) ?: area, lat, lng, c?.id, c?.name, selo.Nachipa01.domain.Cities.nearestNeighbourhood(lat, lng), c != null,
            landmark = p.getString("landmark", null)?.ifBlank { null }, unit = stand.ifBlank { null }, road = p.getString("road", null)?.ifBlank { null }, directions = p.getString("directions", null))
    }
}

/** "34774 Alick Nkhata Rd, Lusaka, Zambia" → "Alick Nkhata Rd" (same rule as the server). */
fun roadFromAddress(address: String): String {
    val first = address.split(",").firstOrNull()?.trim().orEmpty().replace(Regex("^(?i)(plot|stand|house|no\\.?)?\\s*[\\d/-]+[a-z]?\\s+"), "").trim()
    return if (Regex("(?i)\\b(rd|road|street|st|avenue|ave|drive|dr|way|close|crescent|lane|ln|highway|hwy|boulevard|blvd)\\b").containsMatchIn(first)) first else ""
}
