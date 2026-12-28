package selo.Nachipa01.domain

import com.google.android.gms.tasks.TaskCompletionSource
import com.google.android.gms.tasks.Tasks
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import selo.Nachipa01.data.repo.saved

/** Saves on the phone never leave a button loading when there is no signal. */
class SavedTest {
    @Test fun `with no answer from the server the screen carries on`() = runBlocking {
        withTimeout(3_000) { TaskCompletionSource<Void>().task.saved(waitMs = 100) }
    }
    @Test fun `a confirmed save returns at once`() = runBlocking {
        val t = System.currentTimeMillis()
        Tasks.forResult("ok").saved(waitMs = 5_000)
        assertTrue(System.currentTimeMillis() - t < 2_000)
    }
    @Test fun `a refused save is still an error`() = runBlocking {
        val e = runCatching { Tasks.forException<Void>(IllegalStateException("refused")).saved(waitMs = 1_000) }.exceptionOrNull()
        assertEquals("refused", e?.message)
    }
    @Test fun `a refusal after the wait is reported`() = runBlocking {
        val s = TaskCompletionSource<Void>(); var late: String? = null
        s.task.saved(waitMs = 50) { late = it.message }
        s.setException(IllegalStateException("too late"))
        assertEquals("too late", late)
    }
}
