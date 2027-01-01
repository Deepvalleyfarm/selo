package selo.Nachipa01.data.repo

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * The last answer the server gave for a main screen (home rows, stories, seller dashboard), kept in the app's private
 * storage per account, so the screen can show it straight away while the fresh one loads. Removed at log out.
 */
class ScreenCache(ctx: Context) {
    private val dir = File(ctx.filesDir, "screen_cache")
    private fun file(uid: String, name: String) = File(dir, "${uid}_$name.json".replace(Regex("[^A-Za-z0-9_.-]"), "-"))

    @Synchronized fun save(uid: String, name: String, answer: Map<*, *>) {
        runCatching {
            dir.mkdirs(); val f = file(uid, name); val tmp = File(dir, f.name + ".tmp")
            tmp.writeText(JSONObject(answer).toString()); tmp.renameTo(f)   // never a half-written file
        }
    }
    @Synchronized fun load(uid: String, name: String): Map<String, Any?>? = runCatching { plain(JSONObject(file(uid, name).readText())) }.getOrNull()
    @Synchronized fun clear() { dir.listFiles()?.forEach { it.delete() } }

    private fun plain(o: JSONObject): Map<String, Any?> = o.keys().asSequence().associateWith { unwrap(o.get(it)) }
    private fun unwrap(v: Any?): Any? = when (v) {
        JSONObject.NULL -> null; is JSONObject -> plain(v); is JSONArray -> List(v.length()) { unwrap(v.get(it)) }; else -> v
    }
}
