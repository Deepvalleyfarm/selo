package selo.Nachipa01.ui.screens.auth

import android.net.Uri
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import selo.Nachipa01.data.model.Role
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.components.*

/**
 * Upload or replace identity documents while the account is pending verification (also after compliance asks for
 * them). ID photos come from the camera or gallery; the portrait is a live selfie from the front camera only.
 */
@Composable
fun KycUploadScreen(onBack: () -> Unit) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    val role = app.session.value?.role
    val required = when (role) {
        Role.RIDER -> listOf("idFront" to "NRC or passport (front)", "idBack" to "NRC or passport (back)", "licenceFront" to "Driver's licence (front)", "licenceBack" to "Driver's licence (back)", "portrait" to "Portrait selfie")
        else -> listOf("idFront" to "NRC or passport (front)", "idBack" to "NRC or passport (back)", "portrait" to "Portrait selfie")
    }
    val optional = if (role == Role.SELLER || role == Role.AGENT) listOf("businessReg" to "Certificate of incorporation (companies only)") else emptyList()
    val docs = remember { mutableStateMapOf<String, Uri>() }
    var busy by remember { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var done by remember { mutableStateOf(false) }
    Column(Modifier.fillMaxSize()) {
        SeloHeader("Verification documents", "Needed before your account is activated", onBack = onBack)
        FormColumn {
            if (done) {
                NoteBox("Documents received. Our compliance team reviews them within 24–48 hours and you'll get a notification.", Tone.OK, Icons.Outlined.CheckCircle)
                PrimaryButton("Done", onClick = onBack)
                return@FormColumn
            }
            Sub("Take clear photos in good light with all four corners visible. Uploading again replaces earlier photos of the same document.")
            (required + optional).forEach { (key, label) ->
                val pick = if (key == "portrait") rememberSelfieCapture { docs[key] = it } else rememberPhotoSource(label) { docs[key] = it }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    DocTile(label + if (optional.any { it.first == key }) "" else " *", key in docs, Modifier.weight(1f)) { pick() }
                }
            }
            ErrorText(error)
            val missing = required.firstOrNull { it.first !in docs }?.second
            PrimaryButton(busy ?: "Submit documents", loading = busy != null, enabled = missing == null && busy == null, whyDisabled = missing?.let { "Add: $it" }) {
                busy = "Uploading"; error = null
                scope.launch {
                    runCatching { app.backend.submitKycDocuments(docs.toMap()) { busy = it } }
                        .onSuccess { done = true }.onFailure { error = it.message ?: "Upload failed. Check your connection and try again." }
                    busy = null
                }
            }
        }
    }
}
