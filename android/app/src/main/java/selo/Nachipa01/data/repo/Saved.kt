package selo.Nachipa01.data.repo

import com.google.android.gms.tasks.Task
import java.util.concurrent.Executor
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withTimeoutOrNull

/** How long a screen waits for the server to confirm a save that is already kept on the phone. */
const val SAVE_WAIT_MS = 5_000L

/**
 * For Firestore and Realtime Database writes only. The SDK applies the write on the phone at once and sends it when there
 * is a connection, but its Task finishes only when the server answers: with no signal, `await()` waits for ever and the
 * button keeps loading. This waits up to [waitMs], then carries on; the write is still sent later.
 * A refusal within that time is thrown as usual. A later one is undone by the SDK and passed to [onLateRefusal].
 */
suspend fun <T> Task<T>.saved(waitMs: Long = SAVE_WAIT_MS, onLateRefusal: (Exception) -> Unit = {}) {
    val answered = withTimeoutOrNull(waitMs) { await(); true }
    if (answered == null) addOnFailureListener(Executor { it.run() }) { onLateRefusal(it) }
}
