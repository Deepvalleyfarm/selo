package selo.Nachipa01.ui.components

import android.Manifest
import android.content.pm.PackageManager
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageCapture
import androidx.camera.core.ImageCaptureException
import androidx.camera.view.CameraController
import androidx.camera.view.LifecycleCameraController
import androidx.camera.view.PreviewView
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.core.content.ContextCompat
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.theme.Selo
import java.io.File

/**
 * Portrait selfie for KYC: opens the FRONT camera inside the app. There is deliberately no gallery option,
 * so the photo is taken live by the person signing up. The saved photo is not mirrored, so it matches the ID.
 */
@Composable
fun rememberSelfieCapture(onPhoto: (Uri) -> Unit): () -> Unit {
    val ctx = LocalContext.current
    val app = LocalAppState.current
    var open by remember { mutableStateOf(false) }
    val current by rememberUpdatedState(onPhoto)
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) open = true else app.fail("Camera permission is needed to take your selfie. Allow it in Settings.")
    }
    if (open) SelfieDialog(onDismiss = { open = false }) { uri -> open = false; current(uri); app.ok("Selfie added") }
    return {
        if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) open = true
        else permission.launch(Manifest.permission.CAMERA)
    }
}

@Composable
private fun SelfieDialog(onDismiss: () -> Unit, onTaken: (Uri) -> Unit) {
    val ctx = LocalContext.current
    val owner = LocalLifecycleOwner.current
    val app = LocalAppState.current
    var busy by remember { mutableStateOf(false) }
    val controller = remember {
        LifecycleCameraController(ctx).apply {
            cameraSelector = CameraSelector.DEFAULT_FRONT_CAMERA
            setEnabledUseCases(CameraController.IMAGE_CAPTURE)
        }
    }
    var noFront by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        controller.bindToLifecycle(owner)
        controller.initializationFuture.addListener({
            noFront = !runCatching { controller.hasCamera(CameraSelector.DEFAULT_FRONT_CAMERA) }.getOrDefault(true)
        }, ContextCompat.getMainExecutor(ctx))
    }
    DisposableEffect(Unit) { onDispose { controller.unbind() } }

    fun shoot() {
        if (busy) return
        busy = true
        val dir = File(ctx.filesDir, "captures").apply { mkdirs() }
        val f = File(dir, "selfie_${System.currentTimeMillis()}.jpg")
        // Not mirrored on save: the selfie must match the face on the ID document.
        val opts = ImageCapture.OutputFileOptions.Builder(f).setMetadata(ImageCapture.Metadata().apply { isReversedHorizontal = false }).build()
        controller.takePicture(opts, ContextCompat.getMainExecutor(ctx), object : ImageCapture.OnImageSavedCallback {
            override fun onImageSaved(r: ImageCapture.OutputFileResults) { busy = false; onTaken(Uri.fromFile(f)) }
            override fun onError(e: ImageCaptureException) { busy = false; app.fail("Couldn't take the selfie. Try again.") }
        })
    }

    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Box(Modifier.fillMaxSize().background(Color.Black)) {
            AndroidView({ PreviewView(it).apply { this.controller = controller; scaleType = PreviewView.ScaleType.FILL_CENTER } }, Modifier.fillMaxSize())
            // face guide
            Box(Modifier.align(Alignment.Center).fillMaxWidth(.7f).aspectRatio(.78f).border(3.dp, Color.White.copy(.8f), CircleShape))
            IconButton(onDismiss, Modifier.statusBarsPadding().padding(8.dp)) { Icon(Icons.Outlined.Close, "Close", tint = Color.White) }
            Text(if (noFront) "This phone has no front camera. Ask someone to take your photo with the back camera." else "Put your face inside the oval · good light · no hat or sunglasses",
                color = Color.White, textAlign = TextAlign.Center, fontSize = 14.sp, fontWeight = FontWeight.Bold,
                modifier = Modifier.align(Alignment.TopCenter).statusBarsPadding().padding(top = 56.dp, start = 24.dp, end = 24.dp))
            Box(Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(bottom = 36.dp).size(78.dp).border(4.dp, Color.White, CircleShape)
                .clickable(enabled = !busy) { shoot() }, contentAlignment = Alignment.Center) {
                if (busy) CircularProgressIndicator(color = Color.White) else Box(Modifier.size(60.dp).background(Selo.Red, CircleShape))
            }
        }
    }
    LaunchedEffect(noFront) { if (noFront) controller.cameraSelector = CameraSelector.DEFAULT_BACK_CAMERA }
}
