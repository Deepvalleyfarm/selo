package selo.Nachipa01.data.log

import android.os.Build
import com.google.firebase.functions.FirebaseFunctions
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await
import selo.Nachipa01.BuildConfig

/**
 * The app's own activity events (screens opened, errors shown to the user, crashes), sent in small batches to the
 * platform log (`app_logEvents` → appEvents). Server calls are already logged on the server; this adds what only the
 * phone sees. Never contains PINs, answers or document contents. Best effort: a failed send is retried once, then dropped.
 */
object ActivityLog {
    private val queue = ArrayDeque<Map<String, Any?>>()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var functions: (() -> FirebaseFunctions)? = null
    @Volatile private var msisdn: String? = null
    @Volatile private var screen: String? = null
    private var started = false

    /** [f] is asked for only when the first batch is sent. */
    fun init(f: () -> FirebaseFunctions) {
        functions = f
        if (started) return
        started = true
        scope.launch { while (true) { delay(30_000); flush() } }
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { t, e ->
            add("crash", e.javaClass.simpleName, "${e.message}\n${e.stackTrace.take(6).joinToString("\n")}".take(600))
            runCatching { kotlinx.coroutines.runBlocking { kotlinx.coroutines.withTimeoutOrNull(2_000) { flush() } } }
            previous?.uncaughtException(t, e)
        }
    }

    /** The number being used on the login / sign-up screens, so problems before sign-in can be found by number. */
    fun setMsisdn(m: String?) { msisdn = m }

    fun screen(route: String?) {
        val r = route?.substringBefore('/')?.substringBefore('?') ?: return
        if (r == screen) return
        screen = r
        add("screen", r)
    }
    fun action(name: String, detail: String? = null) = add("action", name, detail)
    fun error(name: String, detail: String?) { add("error", name, detail); scope.launch { flush() } }

    private fun add(type: String, name: String, detail: String? = null) = synchronized(queue) {
        if (queue.size >= 200) queue.removeFirst()
        queue.addLast(mapOf("type" to type, "name" to name.take(80), "detail" to detail?.take(600), "screen" to screen, "at" to System.currentTimeMillis()))
    }

    suspend fun flush() {
        val service = functions ?: return
        val batch = synchronized(queue) { List(minOf(50, queue.size)) { queue.removeFirst() } }
        if (batch.isEmpty()) return
        val f = service()
        val payload = mapOf("events" to batch, "msisdn" to msisdn,
            "device" to mapOf("app" to BuildConfig.VERSION_NAME, "os" to "Android ${Build.VERSION.RELEASE}", "model" to "${Build.MANUFACTURER} ${Build.MODEL}"))
        val ok = runCatching { f.getHttpsCallable("app_logEvents").call(payload).await() }.isSuccess ||
            runCatching { delay(2_000); f.getHttpsCallable("app_logEvents").call(payload).await() }.isSuccess
        if (!ok) synchronized(queue) { if (queue.size < 150) batch.asReversed().forEach { queue.addFirst(it) } }
    }
}
