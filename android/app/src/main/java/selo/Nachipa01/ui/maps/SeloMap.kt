package selo.Nachipa01.ui.maps

import android.animation.ValueAnimator
import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Typeface
import android.os.Build
import android.view.ViewGroup
import android.view.animation.LinearInterpolator
import android.widget.FrameLayout
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.LifecycleOwner
import com.google.android.gms.maps.CameraUpdateFactory
import com.google.android.gms.maps.GoogleMap
import com.google.android.gms.maps.model.Circle
import com.google.android.gms.maps.model.CircleOptions
import com.google.android.gms.maps.MapView
import com.google.android.gms.maps.MapsInitializer
import com.google.android.gms.maps.model.BitmapDescriptor
import com.google.android.gms.maps.model.BitmapDescriptorFactory
import com.google.android.gms.maps.model.CameraPosition
import com.google.android.gms.maps.model.Dash
import com.google.android.gms.maps.model.Gap
import com.google.android.gms.maps.model.JointType
import com.google.android.gms.maps.model.LatLngBounds
import com.google.android.gms.maps.model.MapStyleOptions
import com.google.android.gms.maps.model.Marker
import com.google.android.gms.maps.model.MarkerOptions
import com.google.android.gms.maps.model.Polyline
import com.google.android.gms.maps.model.PolylineOptions
import com.google.android.gms.maps.model.RoundCap
import com.google.maps.android.clustering.ClusterItem
import com.google.maps.android.clustering.ClusterManager
import com.google.maps.android.clustering.view.DefaultClusterRenderer
import selo.Nachipa01.BuildConfig
import java.util.WeakHashMap
import com.google.android.gms.maps.model.LatLng as GLatLng

/**
 * Google Maps SDK for Android, used for display only (no Places/Directions calls from the phone).
 *
 * Cost and performance rules:
 *  - Lazy: nothing Maps-related is created until the first map is actually on screen.
 *  - Reused: one MapView per Activity (MapViewPool) moves between screens instead of a new map per screen.
 *  - Diffed: markers and polylines are updated in place (positions animate), never cleared and re-added per GPS fix.
 * Builds without MAPS_ANDROID_API_KEY (and Robolectric tests) use the fallback composable instead.
 */
object Maps {
    /**
     * Which engine draws maps. OpenStreetMap (osmdroid) is the default: streets and names with no API key, tiles cached
     * on the phone for offline use. Google display is used only when switched on (config mapEngine = "google") AND the
     * build has a key whose release fingerprint is registered — otherwise Google shows a blank beige map.
     */
    @Volatile var useGoogle: Boolean = false
    val testing: Boolean get() = Build.FINGERPRINT == "robolectric"
    val enabled: Boolean get() = useGoogle && BuildConfig.MAPS_ENABLED && !testing
    /** Whether the in-app map can show the aerial (satellite) view; otherwise the phone's maps app shows it. */
    val aerialInApp: Boolean get() = enabled
    private var initialized = false
    fun ensureInitialized(ctx: Context) {
        if (initialized) return
        initialized = true
        runCatching { MapsInitializer.initialize(ctx.applicationContext, MapsInitializer.Renderer.LATEST) { } }
    }
}

/* ------------------------------------------------------------------ scene model */

/** RING = start/end circle (Yango-style); ETA = red "3 min" bubble (label = minutes); CAR = rider shown as a car. */
/** TRIP = green "33 min · 6.2 km" label on the route (label = "33 min|6.2 km"). */
enum class PinKind { PICKUP, DROPOFF, RIDER, STORE, BUYER, DONE, RING, ETA, CAR, PLACE, TRIP }

/** Mapped places (OpenStreetMap): colour and symbol per category, shared by both map engines and the filter chips. */
object PlaceStyle {
    val order = listOf("food", "lodging", "fuel", "health", "money", "shopping")
    fun label(cat: String) = when (cat) { "food" -> "Restaurants"; "lodging" -> "Lodges & hotels"; "fuel" -> "Filling stations"; "health" -> "Health"
        "money" -> "Banks & ATMs"; "shopping" -> "Supermarkets"; else -> "Places" }
    fun one(cat: String) = when (cat) { "food" -> "Restaurant"; "lodging" -> "Lodge / hotel"; "fuel" -> "Filling station"; "health" -> "Health"
        "money" -> "Bank / ATM"; "shopping" -> "Supermarket / mall"; else -> "Place" }
    fun color(cat: String?): Int = when (cat) { "food" -> 0xFFEA580C.toInt(); "lodging" -> 0xFF7C3AED.toInt(); "fuel" -> 0xFF0F766E.toInt()
        "health" -> 0xFFDC2626.toInt(); "money" -> 0xFF15803D.toInt(); "shopping" -> 0xFF2563EB.toInt(); else -> 0xFF6B7280.toInt() }
    fun glyph(cat: String?): String = when (cat) { "food" -> "🍴"; "lodging" -> "🛏"; "fuel" -> "⛽"; "health" -> "✚"; "money" -> "🏦"; "shopping" -> "🛒"; else -> "•" }
}
data class MapPin(val id: String, val at: GLatLng, val kind: PinKind, val label: String? = null, val title: String? = null, val rotation: Float = 0f)
data class MapLine(val id: String, val points: List<GLatLng>, val color: Int, val widthDp: Float = 6f, val dashed: Boolean = false)
/** Filled area (demand heat zone): [fill] includes alpha. */
data class MapCircle(val id: String, val center: GLatLng, val radiusM: Double, val fill: Int, val stroke: Int, val strokeDp: Float = 2f)
sealed interface MapCamera {
    /** Fit all points once per [key] (recomputed only when the key changes). */
    data class Fit(val points: List<GLatLng>, val key: String, val paddingDp: Int = 56) : MapCamera
    /** Navigation camera: follows the rider, rotated to the heading, tilted like an in-car view. */
    data class Follow(val target: GLatLng, val bearing: Float, val zoom: Float = 17.2f, val tilt: Float = 50f) : MapCamera
    /** Starts at a point; afterwards the user moves the map. [tilt] > 0 gives a 3D angle (aerial view). */
    data class Center(val target: GLatLng, val zoom: Float = 16.5f, val key: String = "", val tilt: Float = 0f) : MapCamera
}
data class MapScene(val pins: List<MapPin> = emptyList(), val lines: List<MapLine> = emptyList(), val camera: MapCamera? = null,
                    val clusterStores: Boolean = false, val myLocation: Boolean = false, val circles: List<MapCircle> = emptyList(),
                    /** Satellite imagery with labels and 3D buildings (Google display only; OpenStreetMap has no imagery). */
                    val aerial: Boolean = false)

class MapCallbacks(
    val onCameraIdle: ((GLatLng) -> Unit)? = null,
    val onCameraMoveStarted: ((byUser: Boolean) -> Unit)? = null,
    val onPinClick: ((MapPin) -> Unit)? = null,
    val onCircleClick: ((MapCircle) -> Unit)? = null,
)

/* ------------------------------------------------------------------ pool */

private class Claim(val container: FrameLayout, var scene: MapScene, var callbacks: MapCallbacks)

private class PooledMap(val view: MapView) {
    var map: GoogleMap? = null
    val claims = ArrayDeque<Claim>()
    val renderer = SceneRenderer(view.context)
    fun top() = claims.lastOrNull()
}

private object MapViewPool {
    private val pool = WeakHashMap<Activity, PooledMap>()

    fun obtain(activity: Activity): PooledMap = pool.getOrPut(activity) {
        Maps.ensureInitialized(activity)
        val mv = MapView(activity)
        mv.onCreate(null)
        val pm = PooledMap(mv)
        (activity as? LifecycleOwner)?.lifecycle?.let { lc ->
            if (lc.currentState.isAtLeast(Lifecycle.State.STARTED)) mv.onStart()
            if (lc.currentState.isAtLeast(Lifecycle.State.RESUMED)) mv.onResume()
            lc.addObserver(LifecycleEventObserver { _, e ->
                when (e) {
                    Lifecycle.Event.ON_START -> mv.onStart(); Lifecycle.Event.ON_RESUME -> mv.onResume()
                    Lifecycle.Event.ON_PAUSE -> mv.onPause(); Lifecycle.Event.ON_STOP -> mv.onStop()
                    Lifecycle.Event.ON_DESTROY -> { mv.onDestroy(); pool.remove(activity) }
                    else -> Unit
                }
            })
        }
        mv.getMapAsync { gm ->
            pm.map = gm
            gm.uiSettings.apply { isMapToolbarEnabled = false; isCompassEnabled = false; isMyLocationButtonEnabled = false; isIndoorLevelPickerEnabled = false }
            runCatching { gm.setMapStyle(MapStyleOptions(CLEAN_STYLE)) }
            gm.isBuildingsEnabled = false; gm.isIndoorEnabled = false; gm.isTrafficEnabled = false
            pm.top()?.let { pm.renderer.attach(gm, it.scene, it.callbacks, reset = true) }
        }
        pm
    }

    fun claim(pm: PooledMap, c: Claim) {
        pm.claims.addLast(c); moveTo(pm, c)
    }
    fun release(pm: PooledMap, c: Claim) {
        val wasTop = pm.top() === c
        pm.claims.remove(c)
        if (wasTop) pm.top()?.let { moveTo(pm, it) } ?: (pm.view.parent as? ViewGroup)?.removeView(pm.view)
    }
    private fun moveTo(pm: PooledMap, c: Claim) {
        (pm.view.parent as? ViewGroup)?.takeIf { it !== c.container }?.removeView(pm.view)
        if (pm.view.parent == null) c.container.addView(pm.view, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        pm.map?.let { pm.renderer.attach(it, c.scene, c.callbacks, reset = true) }
    }
    fun update(pm: PooledMap, c: Claim) { if (pm.top() === c) pm.map?.let { pm.renderer.attach(it, c.scene, c.callbacks, reset = false) } }
}

private tailrec fun Context.activity(): Activity? = when (this) { is Activity -> this; is ContextWrapper -> baseContext.activity(); else -> null }

/**
 * A Google map showing [scene]. [fallback] renders instead when Maps isn't available (no key, tests).
 */
@Composable
fun SeloMap(scene: MapScene, modifier: Modifier = Modifier, callbacks: MapCallbacks = remember { MapCallbacks() }, fallback: @Composable () -> Unit) {
    if (Maps.testing) { fallback(); return }
    if (!Maps.enabled) { OsmSceneMap(scene, modifier, callbacks); return }
    val activity = LocalContext.current.activity() ?: run { fallback(); return }
    val pm = remember(activity) { MapViewPool.obtain(activity) }
    val claim = remember { Claim(FrameLayout(activity), scene, callbacks) }
    DisposableEffect(pm) { MapViewPool.claim(pm, claim); onDispose { MapViewPool.release(pm, claim) } }
    SideEffect { claim.scene = scene; claim.callbacks = callbacks; MapViewPool.update(pm, claim) }
    AndroidView(factory = { claim.container }, modifier = modifier)
}

/* ------------------------------------------------------------------ renderer (diffing) */

private class StoreItem(val pin: MapPin) : ClusterItem {
    override fun getPosition() = pin.at
    override fun getTitle() = pin.title
    override fun getSnippet(): String? = null
    override fun getZIndex(): Float = 0f
}

private class SceneRenderer(private val ctx: Context) {
    private var map: GoogleMap? = null
    private val markers = HashMap<String, Marker>()
    private val pins = HashMap<String, MapPin>()
    private val lines = HashMap<String, Polyline>()
    private val circles = HashMap<String, Pair<Circle, MapCircle>>()
    private var lastCameraKey: String? = null
    private var cluster: ClusterManager<StoreItem>? = null
    private var clusterIds: Set<String> = emptySet()
    private var callbacks = MapCallbacks()
    private var userMoving = false

    fun attach(gm: GoogleMap, scene: MapScene, cb: MapCallbacks, reset: Boolean) {
        if (reset || map !== gm) {
            gm.clear(); markers.clear(); pins.clear(); lines.clear(); circles.clear(); lastCameraKey = null; cluster = null; clusterIds = emptySet()
            map = gm; callbacks = cb
            gm.setOnCameraMoveStartedListener { r -> userMoving = r == GoogleMap.OnCameraMoveStartedListener.REASON_GESTURE; callbacks.onCameraMoveStarted?.invoke(userMoving) }
            gm.setOnCameraIdleListener { cluster?.onCameraIdle(); callbacks.onCameraIdle?.invoke(gm.cameraPosition.target) }
            gm.setOnCircleClickListener { c -> circles[c.tag as? String]?.second?.let { callbacks.onCircleClick?.invoke(it) } }
            gm.setOnMarkerClickListener { m -> if (cluster?.onMarkerClick(m) == true) true else { pins[m.tag as? String]?.let { p -> callbacks.onPinClick?.invoke(p) }; callbacks.onPinClick != null } }
        }
        callbacks = cb
        // The pooled map is shared between screens, so the map type is set from every scene.
        val type = if (scene.aerial) GoogleMap.MAP_TYPE_HYBRID else GoogleMap.MAP_TYPE_NORMAL
        if (gm.mapType != type) { gm.mapType = type; gm.isBuildingsEnabled = scene.aerial }
        renderPins(gm, scene)
        renderLines(gm, scene.lines)
        renderCircles(gm, scene.circles)
        moveCamera(gm, scene.camera)
    }

    private fun renderPins(gm: GoogleMap, scene: MapScene) {
        val (stores, others) = scene.pins.partition { scene.clusterStores && it.kind == PinKind.STORE }
        if (stores.isNotEmpty()) {
            val cm = cluster ?: ClusterManager<StoreItem>(ctx, gm).also { c ->
                c.renderer = object : DefaultClusterRenderer<StoreItem>(ctx, gm, c) {
                    override fun onBeforeClusterItemRendered(item: StoreItem, o: MarkerOptions) { o.icon(Icons.get(ctx, PinKind.STORE, null)).anchor(.5f, 1f).title(item.pin.title) }
                }
                c.setOnClusterItemClickListener { i -> callbacks.onPinClick?.invoke(i.pin); true }
                c.setOnClusterClickListener { cl -> gm.animateCamera(CameraUpdateFactory.newLatLngZoom(cl.position, gm.cameraPosition.zoom + 2)); true }
                cluster = c
            }
            val ids = stores.map { it.id }.toSet()
            if (ids != clusterIds) { cm.clearItems(); cm.addItems(stores.map(::StoreItem)); cm.cluster(); clusterIds = ids }
        }
        val keep = others.map { it.id }.toSet()
        markers.keys.filter { it !in keep }.forEach { markers.remove(it)?.remove(); pins.remove(it) }
        for (p in others) {
            val m = markers[p.id]
            val old = pins[p.id]
            if (m == null) {
                markers[p.id] = gm.addMarker(MarkerOptions().position(p.at).icon(Icons.get(ctx, p.kind, p.label)).title(p.title)
                    .anchor(.5f, if (p.kind in setOf(PinKind.RIDER, PinKind.BUYER, PinKind.RING, PinKind.CAR)) .5f else 1f).flat(p.kind == PinKind.RIDER || p.kind == PinKind.CAR).rotation(p.rotation)
                    .zIndex(when (p.kind) { PinKind.RIDER, PinKind.CAR -> 10f; PinKind.ETA -> 12f; PinKind.TRIP -> 11f; else -> 1f }))!!.also { it.tag = p.id }
            } else {
                if (old?.kind != p.kind || old.label != p.label) m.setIcon(Icons.get(ctx, p.kind, p.label))
                if (old?.at != p.at) animate(m, p.at)
                if (old?.rotation != p.rotation) m.rotation = p.rotation
            }
            pins[p.id] = p
        }
    }

    /** Smooth glide between GPS fixes (Yango-style moving rider). */
    private fun animate(m: Marker, to: GLatLng) {
        val from = m.position
        ValueAnimator.ofFloat(0f, 1f).apply {
            duration = 900; interpolator = LinearInterpolator()
            addUpdateListener { a -> val f = a.animatedFraction; m.position = GLatLng(from.latitude + (to.latitude - from.latitude) * f, from.longitude + (to.longitude - from.longitude) * f) }
            start()
        }
    }

    private fun renderLines(gm: GoogleMap, ls: List<MapLine>) {
        val keep = ls.map { it.id }.toSet()
        lines.keys.filter { it !in keep }.forEach { lines.remove(it)?.remove() }
        val d = ctx.resources.displayMetrics.density
        for (l in ls) {
            val pl = lines[l.id]
            if (pl == null) lines[l.id] = gm.addPolyline(PolylineOptions().addAll(l.points).color(l.color).width(l.widthDp * d).jointType(JointType.ROUND)
                .startCap(RoundCap()).endCap(RoundCap()).apply { if (l.dashed) pattern(listOf(Dash(18f * d), Gap(10f * d))) })
            else if (pl.points != l.points) pl.points = l.points
        }
    }

    private fun renderCircles(gm: GoogleMap, cs: List<MapCircle>) {
        val keep = cs.map { it.id }.toSet()
        circles.keys.filter { it !in keep }.forEach { circles.remove(it)?.first?.remove() }
        val d = ctx.resources.displayMetrics.density
        for (c in cs) {
            val old = circles[c.id]
            if (old == null) circles[c.id] = gm.addCircle(CircleOptions().center(c.center).radius(c.radiusM).fillColor(c.fill).strokeColor(c.stroke)
                .strokeWidth(c.strokeDp * d).clickable(true).zIndex(0f))!!.also { it.tag = c.id } to c
            else if (old.second != c) { old.first.center = c.center; old.first.radius = c.radiusM; old.first.fillColor = c.fill; old.first.strokeColor = c.stroke; circles[c.id] = old.first to c }
        }
    }

    private fun moveCamera(gm: GoogleMap, cam: MapCamera?) {
        when (cam) {
            null -> Unit
            is MapCamera.Fit -> if (cam.key != lastCameraKey && cam.points.isNotEmpty()) {
                lastCameraKey = cam.key
                if (cam.points.size == 1) gm.moveCamera(CameraUpdateFactory.newLatLngZoom(cam.points[0], 15.5f))
                else {
                    val b = LatLngBounds.builder().apply { cam.points.forEach { include(it) } }.build()
                    val pad = (cam.paddingDp * ctx.resources.displayMetrics.density).toInt()
                    runCatching { gm.moveCamera(CameraUpdateFactory.newLatLngBounds(b, pad)) }
                        .onFailure { gm.moveCamera(CameraUpdateFactory.newLatLngZoom(b.center, 13f)) } // before layout
                }
            }
            is MapCamera.Follow -> if (!userMoving) gm.animateCamera(CameraUpdateFactory.newCameraPosition(
                CameraPosition.Builder().target(cam.target).zoom(cam.zoom).bearing(cam.bearing).tilt(cam.tilt).build()), 900, null)
            is MapCamera.Center -> if (cam.key != lastCameraKey) { lastCameraKey = cam.key
                if (cam.tilt > 0f) gm.animateCamera(CameraUpdateFactory.newCameraPosition(CameraPosition.Builder().target(cam.target).zoom(cam.zoom).tilt(cam.tilt).build()), 700, null)
                else gm.moveCamera(CameraUpdateFactory.newLatLngZoom(cam.target, cam.zoom)) }
        }
    }
}

/** Marker bitmaps drawn once and cached (no image assets, crisp at any density). */
internal object Icons {
    private val cache = HashMap<String, BitmapDescriptor>()
    private val bitmaps = HashMap<String, Bitmap>()
    fun get(ctx: Context, kind: PinKind, label: String?): BitmapDescriptor = cache.getOrPut("$kind|$label") { BitmapDescriptorFactory.fromBitmap(bitmap(ctx, kind, label)) }
    /** The same marker art as a plain bitmap (OpenStreetMap renderer). */
    fun bitmap(ctx: Context, kind: PinKind, label: String?): Bitmap = bitmaps.getOrPut("$kind|$label") {
        val d = ctx.resources.displayMetrics.density
        val bmp = when (kind) {
            PinKind.RIDER -> circle(d, 30, 0xFF1D6A45.toInt(), arrow = true)
            PinKind.RING -> ring(d)
            PinKind.ETA -> etaBubble(d, label ?: "–")
            PinKind.CAR -> car(d)
            PinKind.BUYER -> circle(d, 22, 0xFF2563EB.toInt(), null)
            PinKind.PLACE -> pin(d, PlaceStyle.color(label), PlaceStyle.glyph(label))
            PinKind.TRIP -> tripBubble(d, label ?: "")
            else -> pin(d, when (kind) { PinKind.PICKUP -> 0xFFC8102E.toInt(); PinKind.DROPOFF -> 0xFF1F2937.toInt(); PinKind.STORE -> 0xFFC8102E.toInt(); else -> 0xFF9CA3AF.toInt() },
                label ?: when (kind) { PinKind.PICKUP -> "P"; PinKind.DROPOFF -> "D"; PinKind.STORE -> "S"; else -> "✓" })
        }
        bmp
    }
    private fun pin(d: Float, color: Int, text: String): Bitmap {
        val w = (34 * d).toInt(); val h = (46 * d).toInt()
        val b = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888); val c = Canvas(b)
        val p = Paint(Paint.ANTI_ALIAS_FLAG)
        p.color = 0x33000000; c.drawOval(w * .3f, h - 6 * d, w * .7f, h.toFloat(), p)
        p.color = color
        val r = w / 2f - 2 * d
        c.drawPath(Path().apply { moveTo(w / 2f - r * .55f, r * 1.6f); lineTo(w / 2f, h - 4 * d); lineTo(w / 2f + r * .55f, r * 1.6f); close() }, p)
        c.drawCircle(w / 2f, r + 2 * d, r, p)
        p.color = 0xFFFFFFFF.toInt(); c.drawCircle(w / 2f, r + 2 * d, r * .62f, p)
        p.color = color; p.textSize = 13 * d; p.typeface = Typeface.DEFAULT_BOLD; p.textAlign = Paint.Align.CENTER
        c.drawText(text.take(2), w / 2f, r + 2 * d + 4.5f * d, p)
        return b
    }
    /** White disc with a thick dark ring — the route's start and end. */
    private fun ring(d: Float): Bitmap {
        val s = (22 * d).toInt(); val b = Bitmap.createBitmap(s, s, Bitmap.Config.ARGB_8888); val c = Canvas(b)
        val p = Paint(Paint.ANTI_ALIAS_FLAG)
        p.color = 0xFFFFFFFF.toInt(); c.drawCircle(s / 2f, s / 2f, s / 2f, p)
        p.style = Paint.Style.STROKE; p.strokeWidth = 4 * d; p.color = 0xFF2B2B2B.toInt(); c.drawCircle(s / 2f, s / 2f, s / 2f - 3.5f * d, p)
        return b
    }
    /** Red rounded bubble with the minutes on two lines and a pointer, sitting above the destination. */
    private fun etaBubble(d: Float, minutes: String): Bitmap {
        val w = (58 * d).toInt(); val h = (64 * d).toInt(); val b = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888); val c = Canvas(b)
        val p = Paint(Paint.ANTI_ALIAS_FLAG)
        p.color = 0x33000000; c.drawRoundRect(2 * d, 3 * d, w - 2 * d, h - 10 * d, 14 * d, 14 * d, p)
        p.color = 0xFFFFFFFF.toInt(); c.drawRoundRect(0f, 0f, w.toFloat(), h - 12 * d, 15 * d, 15 * d, p)
        p.color = 0xFFE5322D.toInt(); c.drawRoundRect(3 * d, 3 * d, w - 3 * d, h - 15 * d, 12 * d, 12 * d, p)
        p.color = 0xFFFFFFFF.toInt(); c.drawPath(Path().apply { moveTo(w / 2f - 7 * d, h - 12.5f * d); lineTo(w / 2f + 7 * d, h - 12.5f * d); lineTo(w / 2f, h - 4 * d); close() }, p)
        p.textAlign = Paint.Align.CENTER; p.typeface = Typeface.DEFAULT_BOLD
        p.textSize = 19 * d; c.drawText(minutes, w / 2f, 24 * d, p)
        p.typeface = Typeface.DEFAULT; p.textSize = 12 * d; c.drawText("min", w / 2f, 40 * d, p)
        return b
    }
    /** Green pill with the trip time (big) and distance (small), pointing at the route: "33 min|6.2 km". */
    private fun tripBubble(d: Float, label: String): Bitmap {
        val (top, sub) = label.split('|').let { it[0] to it.getOrNull(1) }
        val p = Paint(Paint.ANTI_ALIAS_FLAG).apply { typeface = Typeface.DEFAULT_BOLD; textAlign = Paint.Align.CENTER }
        p.textSize = 16 * d; val wTop = p.measureText(top)
        p.textSize = 11 * d; val wSub = sub?.let { p.measureText(it) } ?: 0f
        val w = (maxOf(wTop, wSub) + 26 * d).toInt(); val bodyH = (if (sub != null) 42 else 30) * d; val h = (bodyH + 9 * d).toInt()
        val b = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888); val c = Canvas(b)
        p.color = 0x33000000; c.drawRoundRect(1.5f * d, 2.5f * d, w - 1.5f * d, bodyH + 1.5f * d, 13 * d, 13 * d, p)
        p.color = 0xFFFFFFFF.toInt(); c.drawRoundRect(0f, 0f, w.toFloat(), bodyH, 14 * d, 14 * d, p)
        p.color = 0xFF2E9E4F.toInt(); c.drawRoundRect(2.5f * d, 2.5f * d, w - 2.5f * d, bodyH - 2.5f * d, 12 * d, 12 * d, p)
        c.drawPath(Path().apply { moveTo(w / 2f - 6 * d, bodyH - 3 * d); lineTo(w / 2f + 6 * d, bodyH - 3 * d); lineTo(w / 2f, h.toFloat() - 1 * d); close() }, p)
        p.color = 0xFFFFFFFF.toInt(); p.textSize = 16 * d
        c.drawText(top, w / 2f, (if (sub != null) 20 else 21) * d, p)
        if (sub != null) { p.typeface = Typeface.DEFAULT; p.textSize = 11 * d; c.drawText(sub, w / 2f, 34 * d, p) }
        return b
    }
    /** Top-down car (white body, dark windows) — rotates with the rider's heading. */
    private fun car(d: Float): Bitmap {
        val w = (26 * d).toInt(); val h = (44 * d).toInt(); val b = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888); val c = Canvas(b)
        val p = Paint(Paint.ANTI_ALIAS_FLAG)
        p.color = 0x40000000; c.drawRoundRect(2 * d, 3 * d, w.toFloat(), h.toFloat(), 9 * d, 9 * d, p)
        p.color = 0xFFFFFFFF.toInt(); c.drawRoundRect(0f, 0f, w - 2 * d, h - 3 * d, 9 * d, 9 * d, p)
        p.style = Paint.Style.STROKE; p.strokeWidth = 1.2f * d; p.color = 0xFF9CA3AF.toInt(); c.drawRoundRect(0.6f * d, 0.6f * d, w - 2.6f * d, h - 3.6f * d, 9 * d, 9 * d, p)
        p.style = Paint.Style.FILL; p.color = 0xFF1F2937.toInt()
        c.drawRoundRect(3.5f * d, 9 * d, w - 5.5f * d, 17 * d, 4 * d, 4 * d, p)     // windscreen
        c.drawRoundRect(4.5f * d, 29 * d, w - 6.5f * d, 35 * d, 3 * d, 3 * d, p)     // rear window
        return b
    }
    private fun circle(d: Float, sizeDp: Int, color: Int, arrow: Boolean?): Bitmap {
        val s = (sizeDp * d).toInt(); val b = Bitmap.createBitmap(s, s, Bitmap.Config.ARGB_8888); val c = Canvas(b)
        val p = Paint(Paint.ANTI_ALIAS_FLAG)
        p.color = 0xFFFFFFFF.toInt(); c.drawCircle(s / 2f, s / 2f, s / 2f, p)
        p.color = color; c.drawCircle(s / 2f, s / 2f, s / 2f - 3 * d, p)
        if (arrow == true) { p.color = 0xFFFFFFFF.toInt()
            c.drawPath(Path().apply { moveTo(s / 2f, s * .22f); lineTo(s * .72f, s * .74f); lineTo(s / 2f, s * .62f); lineTo(s * .28f, s * .74f); close() }, p) }
        return b
    }
}

/** Light, calm basemap (like ride-hailing apps): pale land, white roads, soft labels, no business clutter. */
private const val CLEAN_STYLE = """[
 {"elementType":"geometry","stylers":[{"color":"#f3f2ee"}]},
 {"elementType":"labels.text.fill","stylers":[{"color":"#6b6b6b"}]},
 {"elementType":"labels.text.stroke","stylers":[{"color":"#ffffff"}]},
 {"featureType":"road","elementType":"geometry","stylers":[{"color":"#ffffff"}]},
 {"featureType":"road","elementType":"geometry.stroke","stylers":[{"color":"#e2e0da"}]},
 {"featureType":"road.arterial","elementType":"geometry","stylers":[{"color":"#ffffff"}]},
 {"featureType":"road.highway","elementType":"geometry","stylers":[{"color":"#ffffff"}]},
 {"featureType":"road.highway","elementType":"geometry.stroke","stylers":[{"color":"#d9d6cf"}]},
 {"featureType":"road","elementType":"labels.icon","stylers":[{"visibility":"off"}]},
 {"featureType":"poi","elementType":"labels.icon","stylers":[{"visibility":"off"}]},
 {"featureType":"poi.business","stylers":[{"visibility":"off"}]},
 {"featureType":"poi.park","elementType":"geometry","stylers":[{"color":"#dcebd6"}]},
 {"featureType":"landscape.man_made","elementType":"geometry","stylers":[{"color":"#eeece7"}]},
 {"featureType":"water","elementType":"geometry","stylers":[{"color":"#cfe3ee"}]},
 {"featureType":"transit","stylers":[{"visibility":"off"}]}
]"""
