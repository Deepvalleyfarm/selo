package selo.Nachipa01.ui.components

import android.provider.Settings
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.widthIn
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import selo.Nachipa01.ui.theme.Selo
import kotlin.math.PI
import kotlin.math.sin

/** Timings of the opening animation, in milliseconds. */
internal object SplashTiming {
    const val STAGGER = 60f; const val LETTER = 480f
    const val WAVE_START = 1080f; const val WAVE_STAGGER = 28f; const val HOP = 240f
    const val EXIT_START = 1680f; const val EXIT = 340f
    const val TOTAL = 2020
}

/**
 * Opening screen: the white logo on Selo red. The letters rise one after another from behind a hidden edge, a wave runs
 * through them, and the red screen slides up to show the app, which has been loading underneath. The logo stays pure white
 * on red throughout: nothing is faded or tinted. With animations turned off on the phone it shows still.
 */
@Composable
fun SplashScreen(onDone: () -> Unit) {
    val done by rememberUpdatedState(onDone)
    val ctx = LocalContext.current
    val still = remember { Settings.Global.getFloat(ctx.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f }
    val clock = remember { Animatable(if (still) SplashTiming.EXIT_START else 0f) }
    LaunchedEffect(Unit) {
        if (still) kotlinx.coroutines.delay(700)
        else {
            // Let the app underneath draw first (the heaviest moment of a start), so the letters move smoothly.
            repeat(3) { withFrameNanos { } }
            clock.animateTo(SplashTiming.TOTAL.toFloat(), tween(SplashTiming.TOTAL, easing = LinearEasing))
        }
        done()
    }
    SplashFrame { clock.value }
}

private fun part(ms: Float, start: Float, length: Float) = ((ms - start) / length).coerceIn(0f, 1f)

/** Ends at 1 after going slightly past it, so each letter lands with a small bounce. */
private fun overshoot(t: Float): Float { val u = t - 1f; return 1f + 2.4f * u * u * u + 1.4f * u * u }

/** One moment of the animation. [ms] is read only while drawing, so nothing is laid out again between frames. */
@Composable
internal fun SplashFrame(ms: () -> Float) {
    Box(
        Modifier.fillMaxSize()
            .graphicsLayer { val e = part(ms(), SplashTiming.EXIT_START, SplashTiming.EXIT); translationY = -size.height * e * e }
            .background(Selo.Red)
            .pointerInput(Unit) { awaitPointerEventScope { while (true) awaitPointerEvent().changes.forEach { it.consume() } } },
        contentAlignment = Alignment.Center,
    ) {
        Canvas(Modifier.widthIn(max = 340.dp).fillMaxWidth(0.72f).aspectRatio(WordmarkArt.WIDTH / WordmarkArt.HEIGHT)
            .semantics { contentDescription = "SeloNachipa" }) {
            val now = ms()
            val k = size.width / WordmarkArt.WIDTH
            val h = WordmarkArt.HEIGHT
            scale(k, k, Offset.Zero) {
                clipRect(-h, -2 * h, WordmarkArt.WIDTH + h, h + 2f) {
                    WordmarkArt.letters.forEachIndexed { i, letter ->
                        val t = part(now, i * SplashTiming.STAGGER, SplashTiming.LETTER)
                        if (t > 0f) {
                            val p = overshoot(t)
                            val hop = sin(PI.toFloat() * part(now, SplashTiming.WAVE_START + i * SplashTiming.WAVE_STAGGER, SplashTiming.HOP))
                            withTransform({
                                translate(0f, (1f - p) * h * 1.25f - hop * h * 0.22f)
                                rotate((1f - p) * 14f, letter.getBounds().center)
                            }) { drawPath(letter, Color.White) }
                        }
                    }
                }
            }
        }
    }
}
