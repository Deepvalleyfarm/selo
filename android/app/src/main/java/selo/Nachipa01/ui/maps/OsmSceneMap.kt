package selo.Nachipa01.ui.maps

import android.annotation.SuppressLint
import android.graphics.DashPathEffect
import android.graphics.Paint
import android.graphics.drawable.BitmapDrawable
import android.os.Handler
import android.os.Looper
import android.view.MotionEvent
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import org.osmdroid.events.MapListener
import org.osmdroid.events.ScrollEvent
import org.osmdroid.events.ZoomEvent
import org.osmdroid.tileprovider.tilesource.ITileSource
import org.osmdroid.tileprovider.tilesource.TileSourceFactory
import org.osmdroid.tileprovider.tilesource.XYTileSource
import org.osmdroid.util.BoundingBox
import org.osmdroid.util.GeoPoint
import org.osmdroid.views.CustomZoomButtonsController
import org.osmdroid.views.MapView
import org.osmdroid.views.overlay.Marker
import org.osmdroid.views.overlay.Polyline
import com.google.android.gms.maps.model.LatLng as GLatLng

/**
 * Map tiles. OpenStreetMap's standard style shows every road with its name and needs no API key; tiles are cached on
 * the phone (osmdroid cache) so areas already seen keep working offline. [customUrl] lets the platform switch to a
 * hosted tile service (e.g. a paid OSM tile host) from config without an app update.
 */
object SeloTiles {
    @Volatile var customUrl: String? = null
    fun source(): ITileSource = customUrl?.takeIf { it.startsWith("https://") && "{z}" in it }?.let { url ->
        object : XYTileSource("SeloTiles", 3, 19, 256, ".png", arrayOf(url)) {
            override fun getTileURLString(index: Long): String = url.replace("{z}", org.osmdroid.util.MapTileIndex.getZoom(index).toString())
                .replace("{x}", org.osmdroid.util.MapTileIndex.getX(index).toString()).replace("{y}", org.osmdroid.util.MapTileIndex.getY(index).toString())
        }
    } ?: TileSourceFactory.MAPNIK
}

private class OsmState {
    var view: MapView? = null
    val markers = HashMap<String, Marker>()
    val pins = HashMap<String, MapPin>()
    val lines = HashMap<String, Polyline>()
    val circles = HashMap<String, Pair<org.osmdroid.views.overlay.Polygon, MapCircle>>()
    var lastCameraKey: String? = null
    var callbacks = MapCallbacks()
    var touching = false
    var moving = false
    val handler = Handler(Looper.getMainLooper())
    val idle = Runnable { moving = false; view?.mapCenter?.let { c -> callbacks.onCameraIdle?.invoke(GLatLng(c.latitude, c.longitude)) } }
}

private fun gp(l: GLatLng) = GeoPoint(l.latitude, l.longitude)

/** The [MapScene] drawn on OpenStreetMap: same pins, routes, camera modes and callbacks as the Google renderer. */
@SuppressLint("ClickableViewAccessibility")
@Composable
internal fun OsmSceneMap(scene: MapScene, modifier: Modifier, callbacks: MapCallbacks) {
    val ctx = LocalContext.current
    val st = remember { OsmState() }
    st.callbacks = callbacks
    val owner = LocalLifecycleOwner.current
    DisposableEffect(owner) {
        val obs = LifecycleEventObserver { _, e -> when (e) { Lifecycle.Event.ON_RESUME -> st.view?.onResume(); Lifecycle.Event.ON_PAUSE -> st.view?.onPause(); else -> Unit } }
        owner.lifecycle.addObserver(obs)
        onDispose { owner.lifecycle.removeObserver(obs); st.handler.removeCallbacks(st.idle); st.view?.onDetach(); st.view = null }
    }
    AndroidView(factory = { c ->
        MapView(c).apply {
            setTileSource(SeloTiles.source()); setMultiTouchControls(true); isTilesScaledToDpi = true
            zoomController.setVisibility(CustomZoomButtonsController.Visibility.NEVER)
            minZoomLevel = 5.0; maxZoomLevel = 19.5
            controller.setZoom(14.0); controller.setCenter(GeoPoint(-15.4167, 28.2833))
            setOnTouchListener { _, ev ->
                when (ev.actionMasked) { MotionEvent.ACTION_DOWN -> st.touching = true; MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> st.touching = false }
                false
            }
            addMapListener(object : MapListener {
                private fun moved(): Boolean {
                    if (!st.moving) { st.moving = true; st.callbacks.onCameraMoveStarted?.invoke(st.touching) }
                    st.handler.removeCallbacks(st.idle); st.handler.postDelayed(st.idle, 280); return false
                }
                override fun onScroll(event: ScrollEvent?) = moved()
                override fun onZoom(event: ZoomEvent?) = moved()
            })
            st.view = this
        }
    }, update = { mv -> render(ctx, mv, st, scene) }, modifier = modifier)
}

private fun render(ctx: android.content.Context, mv: MapView, st: OsmState, scene: MapScene) {
    // pins (diffed: positions update in place)
    val keep = scene.pins.map { it.id }.toSet()
    st.markers.keys.filter { it !in keep }.forEach { id -> st.markers.remove(id)?.let { mv.overlays.remove(it) }; st.pins.remove(id) }
    for (p in scene.pins) {
        val old = st.pins[p.id]
        val m = st.markers[p.id] ?: Marker(mv).also { mk ->
            mk.setOnMarkerClickListener { _, _ -> st.pins[p.id]?.let { st.callbacks.onPinClick?.invoke(it) }; st.callbacks.onPinClick != null }
            mk.infoWindow = null
            st.markers[p.id] = mk; mv.overlays.add(mk)
        }
        if (old == null || old.kind != p.kind || old.label != p.label) {
            m.icon = BitmapDrawable(ctx.resources, Icons.bitmap(ctx, p.kind, p.label))
            m.setAnchor(Marker.ANCHOR_CENTER, if (p.kind in setOf(PinKind.RIDER, PinKind.BUYER, PinKind.RING, PinKind.CAR)) Marker.ANCHOR_CENTER else Marker.ANCHOR_BOTTOM)
            m.isFlat = p.kind == PinKind.RIDER || p.kind == PinKind.CAR
        }
        if (old?.at != p.at) m.position = gp(p.at)
        m.rotation = -p.rotation
        m.title = p.title
        st.pins[p.id] = p
    }
    // demand zones (under routes and pins)
    val keepC = scene.circles.map { it.id }.toSet()
    st.circles.keys.filter { it !in keepC }.forEach { id -> st.circles.remove(id)?.let { mv.overlays.remove(it.first) } }
    for (c in scene.circles) {
        val old = st.circles[c.id]
        if (old?.second == c) continue
        val pg = old?.first ?: org.osmdroid.views.overlay.Polygon(mv).also { x ->
            x.infoWindow = null
            x.setOnClickListener { _, _, _ -> st.circles[c.id]?.second?.let { st.callbacks.onCircleClick?.invoke(it) }; st.callbacks.onCircleClick != null }
            mv.overlays.add(0, x)
        }
        pg.points = org.osmdroid.views.overlay.Polygon.pointsAsCircle(gp(c.center), c.radiusM)
        pg.fillPaint.color = c.fill; pg.outlinePaint.color = c.stroke; pg.outlinePaint.strokeWidth = c.strokeDp * ctx.resources.displayMetrics.density
        st.circles[c.id] = pg to c
    }
    // routes
    val d = ctx.resources.displayMetrics.density
    val keepL = scene.lines.map { it.id }.toSet()
    st.lines.keys.filter { it !in keepL }.forEach { id -> st.lines.remove(id)?.let { mv.overlays.remove(it) } }
    for (l in scene.lines) {
        val pl = st.lines[l.id] ?: Polyline(mv).also { x ->
            x.outlinePaint.strokeCap = Paint.Cap.ROUND; x.outlinePaint.strokeJoin = Paint.Join.ROUND
            st.lines[l.id] = x; mv.overlays.add(0, x) // under the pins
        }
        pl.outlinePaint.color = l.color; pl.outlinePaint.strokeWidth = l.widthDp * d
        pl.outlinePaint.pathEffect = if (l.dashed) DashPathEffect(floatArrayOf(18f * d, 10f * d), 0f) else null
        val pts = l.points.map(::gp)
        if (pl.actualPoints.size != pts.size || pl.actualPoints.firstOrNull() != pts.firstOrNull() || pl.actualPoints.lastOrNull() != pts.lastOrNull()) pl.setPoints(pts)
    }
    // camera
    when (val cam = scene.camera) {
        null -> Unit
        is MapCamera.Fit -> if (cam.key != st.lastCameraKey && cam.points.isNotEmpty()) {
            st.lastCameraKey = cam.key
            if (cam.points.size == 1) { mv.controller.setZoom(16.0); mv.controller.setCenter(gp(cam.points[0])) }
            else {
                val box = BoundingBox.fromGeoPointsSafe(cam.points.map(::gp))
                val pad = (cam.paddingDp * d).toInt()
                mv.post { runCatching { mv.zoomToBoundingBox(box.increaseByScale(1.15f), false, pad) }.onFailure { mv.controller.setCenter(box.centerWithDateLine) } }
            }
        }
        is MapCamera.Follow -> if (!st.touching) { mv.controller.animateTo(gp(cam.target), cam.zoom.toDouble().coerceAtMost(18.5), 900L); mv.mapOrientation = -cam.bearing }
        is MapCamera.Center -> if (cam.key != st.lastCameraKey) { st.lastCameraKey = cam.key; mv.controller.setZoom(cam.zoom.toDouble().coerceAtMost(18.5)); mv.controller.setCenter(gp(cam.target)) }
    }
    mv.invalidate()
}
