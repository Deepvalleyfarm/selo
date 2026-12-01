package selo.Nachipa01.ui.screens.auth

import android.app.Activity
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Build
import android.util.Base64
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import com.google.android.gms.auth.api.phone.SmsRetriever
import com.google.android.gms.common.api.CommonStatusCodes
import com.google.android.gms.common.api.Status
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import selo.Nachipa01.data.model.OtpChallenge
import selo.Nachipa01.data.repo.DemoBackend
import selo.Nachipa01.domain.Validation
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.components.*
import selo.Nachipa01.ui.theme.Selo
import java.security.MessageDigest

/** Pulls the 6-digit PIN out of an SMS body (pure; unit-tested). */
fun extractOtp(message: String?): String? = message?.let { Regex("(?<!\\d)(\\d{6})(?!\\d)").find(it)?.groupValues?.get(1) }

/**
 * Listens for the Beem OTP SMS without the SMS permission:
 *  - SMS Retriever (zero-tap) when the SMS ends with this app's 11-character hash (configured in the Beem template);
 *  - SMS User Consent (one tap on "Allow") for any SMS containing a code — works even without the hash.
 * Both stop after one message or five minutes (Play services limit). The listener stays on for as long as a code is
 * pending (SMS can take well over 30 s to arrive); only the "Verifying automatically…" spinner is limited to 30 s.
 */
@Composable
private fun rememberSmsCodeListener(active: Boolean, key: Any?, onCode: (String) -> Unit) {
    val ctx = LocalContext.current
    val current by rememberUpdatedState(onCode)
    val consent = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
        if (r.resultCode == Activity.RESULT_OK) extractOtp(r.data?.getStringExtra(SmsRetriever.EXTRA_SMS_MESSAGE))?.let(current)
    }
    DisposableEffect(active, key) {
        if (!active || Build.FINGERPRINT == "robolectric") return@DisposableEffect onDispose { }
        val client = SmsRetriever.getClient(ctx)
        runCatching { client.startSmsRetriever(); client.startSmsUserConsent(null) }
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(c: Context, intent: Intent) {
                if (intent.action != SmsRetriever.SMS_RETRIEVED_ACTION) return
                val extras = intent.extras ?: return
                @Suppress("DEPRECATION") val status = extras.get(SmsRetriever.EXTRA_STATUS) as? Status ?: return
                if (status.statusCode != CommonStatusCodes.SUCCESS) return
                extractOtp(extras.getString(SmsRetriever.EXTRA_SMS_MESSAGE))?.let { current(it); return }
                @Suppress("DEPRECATION") val consentIntent = extras.getParcelable<Intent>(SmsRetriever.EXTRA_CONSENT_INTENT)
                if (consentIntent != null) runCatching { consent.launch(consentIntent) }
            }
        }
        ContextCompat.registerReceiver(ctx, receiver, IntentFilter(SmsRetriever.SMS_RETRIEVED_ACTION), SmsRetriever.SEND_PERMISSION, null, ContextCompat.RECEIVER_EXPORTED)
        onDispose { runCatching { ctx.unregisterReceiver(receiver) } }
    }
}

/**
 * BEEM-OTP-001 OTP screen: sends the PIN, auto-detects it from the SMS (WhatsApp-style) and verifies immediately,
 * or lets the user type it into six boxes. Shows how long the code works; "Resend code" unlocks after a minute.
 */
@Composable
fun OtpVerification(msisdn: String, verified: Boolean, onVerified: (token: String) -> Unit) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    val now = { System.currentTimeMillis() }
    // A code sent earlier for this number (this screen was left and re-opened) is reused while it's still fresh.
    val earlier = app.otpSent[msisdn]?.takeIf { (c, at) -> now() - at < c.expiresInSec * 1000L }
    var challenge by remember(msisdn) { mutableStateOf<OtpChallenge?>(earlier?.first) }
    var code by remember { mutableStateOf("") }
    var sending by remember { mutableStateOf(false) }
    var verifying by remember { mutableStateOf(false) }
    var err by remember { mutableStateOf<String?>(null) }
    var left by remember(msisdn) { mutableIntStateOf(earlier?.let { (c, at) -> (c.expiresInSec - ((now() - at) / 1000).toInt()).coerceAtLeast(0) } ?: 0) }
    // "Resend code" unlocks after resendAfterSec; the code itself keeps working until `left` runs out.
    var resendIn by remember(msisdn) { mutableIntStateOf(earlier?.let { (c, at) -> (c.resendAfterSec - ((now() - at) / 1000).toInt()).coerceAtLeast(0) } ?: 0) }
    // Once a code is accepted, late SMS reads and repeat taps must not verify again (the server would say "already used").
    var done by remember(msisdn) { mutableStateOf(verified) }
    // Seconds "Resend code" stays paused after a refused/failed request, so taps can't use up the SMS allowance.
    var pause by remember(msisdn) { mutableIntStateOf(((app.otpResendPausedUntil[msisdn] ?: 0L) - now()).div(1000).toInt().coerceAtLeast(0)) }
    var listening by remember { mutableStateOf(false) }
    var listenLeft by remember { mutableIntStateOf(0) }

    fun verify(pin: String) {
        val c = challenge ?: return
        if (verifying || done) return
        verifying = true; err = null
        scope.launch {
            runCatching { app.backend.verifySignupOtp(msisdn, c.pinId, pin) }
                .onSuccess { listening = false; done = true; onVerified(it) }
                .onFailure { err = it.message ?: "That code is incorrect. Please try again."; code = "" }
            verifying = false
        }
    }
    fun send() = scope.launch {
        if (sending) return@launch
        sending = true; err = null; code = ""
        runCatching { app.backend.sendSignupOtp(msisdn) }
            .onSuccess { challenge = it; left = it.expiresInSec; resendIn = it.resendAfterSec; listening = true; listenLeft = 30; app.otpSent[msisdn] = it to now() }
            .onFailure { e ->
                val msg = e.message ?: "We couldn't send an SMS right now. Please try again."
                err = msg
                // "Try again in N minutes" from the server → pause Resend that long; any other failure → 30 s.
                val wait = Regex("""Try again in (\d+) minute""").find(msg)?.groupValues?.get(1)?.toIntOrNull()?.times(60) ?: 30
                pause = wait; app.otpResendPausedUntil[msisdn] = now() + wait * 1000L
            }
        sending = false
    }
    LaunchedEffect(msisdn) {
        if (!verified && challenge == null && pause == 0) send()
        else if (!verified && challenge != null && left > 0) { listening = true; listenLeft = minOf(30, left) }
    }
    LaunchedEffect(challenge) { while (left > 0) { delay(1_000); left--; if (resendIn > 0) resendIn-- } }
    LaunchedEffect(pause > 0) { while (pause > 0) { delay(1_000); pause-- } }
    LaunchedEffect(listening, challenge) { while (listening && listenLeft > 0) { delay(1_000); listenLeft-- }; listening = false }
    // Listen whenever a code is pending — including a code reused after re-opening this step — not only while the
    // 30-second spinner shows. Restarts for each new code (key = pinId).
    rememberSmsCodeListener(active = challenge != null && !verified && !done, key = challenge?.pinId) { pin -> if (!verifying && !done) { code = pin; verify(pin) } }

    H("Verify your number", 18)
    if (verified || done) { NoteBox("Number verified.", Tone.OK, Icons.Outlined.CheckCircle); return }
    Sub("We sent a 6-digit code to ${Validation.maskMsisdn(msisdn).let { formatIntl(msisdn) }}")
    PinInput(code, { v -> code = v; err = null; if (v.length == 6) verify(v) }, length = 6, reveal = true, error = err != null)
    if (listening && !verifying) Row(verticalAlignment = Alignment.CenterVertically) {
        CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = Selo.Red)
        Text("  Verifying automatically…", color = Selo.Mute, fontSize = 13.sp)
    }
    if (verifying) Row(verticalAlignment = Alignment.CenterVertically) {
        CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = Selo.Red); Text("  Checking the code…", color = Selo.Mute, fontSize = 13.sp)
    }
    ErrorText(err)
    if (challenge != null) Text(if (left > 0) "Code expires in %d:%02d".format(left / 60, left % 60) else "Code expired", color = if (left > 0) Selo.Mute else Selo.Red, fontSize = 13.sp)
    PrimaryButton("Verify →", loading = verifying, whyDisabled = if (challenge == null) "We're still sending your code…" else "Enter all 6 digits from the SMS.", enabled = code.length == 6 && challenge != null) { verify(code) }
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text("Didn't receive it?", color = Selo.Mute, fontSize = 13.sp)
        val canResend = !sending && (resendIn == 0 || left == 0) && pause == 0
        TextButton({ send() }, enabled = canResend) {
            Text(when { sending -> "Sending…"; pause > 0 -> "Resend in %d:%02d".format(pause / 60, pause % 60); resendIn > 0 && left > 0 -> "Resend in 0:%02d".format(resendIn); else -> "Resend code" },
                color = if (canResend) Selo.Red else Selo.Mute, fontWeight = FontWeight.Bold)
        }
    }
    (app.backend as? DemoBackend)?.v64?.lastOtp?.let { Text("DEMO ONLY · SMS code: $it", color = Selo.AmberDark, fontSize = 12.sp, fontWeight = FontWeight.Bold) }
}

private fun formatIntl(e164: String): String {
    val d = e164.filter { it.isDigit() }
    return if (d.length == 12) "+${d.substring(0, 3)} ${d.substring(3, 6)} ${d.substring(6, 9)} ${d.substring(9)}" else e164
}

/**
 * The 11-character hash Beem's OTP SMS must end with for zero-tap SMS Retriever. Computed from this APK's signing
 * certificate; log it once from a release build and paste it into the Beem OTP template.
 */
object AppHash {
    fun compute(ctx: Context): String? = runCatching {
        val sigs = if (Build.VERSION.SDK_INT >= 28) ctx.packageManager.getPackageInfo(ctx.packageName, android.content.pm.PackageManager.GET_SIGNING_CERTIFICATES).signingInfo!!.apkContentsSigners
            else @Suppress("DEPRECATION") ctx.packageManager.getPackageInfo(ctx.packageName, android.content.pm.PackageManager.GET_SIGNATURES).signatures!!
        val md = MessageDigest.getInstance("SHA-256")
        md.update("${ctx.packageName} ${sigs[0].toCharsString()}".toByteArray(Charsets.UTF_8))
        Base64.encodeToString(md.digest().copyOfRange(0, 9), Base64.NO_PADDING or Base64.NO_WRAP).substring(0, 11)
    }.getOrNull()
}
