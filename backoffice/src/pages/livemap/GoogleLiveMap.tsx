import { useEffect, useRef } from "react";
import { loadGoogleMaps } from "../../lib/gmaps";
import { boundaryPaths, COLORS, isStale, ZAMBIA, zonesBounds, type Cluster, type MapCity, type MapRider, type MapZone } from "./model";

export interface LiveMapProps {
  view: "city" | "country"; city: MapCity | null; zones: MapZone[]; zoneCounts: Record<string, { active: number; on_delivery: number; inactive: number }>;
  riders: MapRider[]; clusters: Cluster[]; cities: MapCity[]; selected: string | null; trail: { lat: number; lng: number }[] | null;
  /** Country view frame (the chosen country's activated cities); Zambia when not given. */
  bounds?: { south: number; west: number; north: number; east: number } | null;
  onSelect: (id: string | null) => void; onCity: (id: string) => void; onViewport: (v: { bbox: string; zoom: number }) => void; onFail?: () => void;
}

const dot = (g: any, color: string, selected: boolean, stale: boolean) => ({ path: g.SymbolPath.CIRCLE, scale: selected ? 9 : 6.5, fillColor: color, fillOpacity: 1,
  strokeColor: stale ? "#F59E0B" : "#ffffff", strokeWeight: stale ? 3 : 2 });

/** Google Maps renderer. Markers are kept per rider id and only moved/restyled when that rider changes. */
export default function GoogleLiveMap(p: LiveMapProps) {
  const el = useRef<HTMLDivElement>(null);
  const st = useRef<{ g: any; map: any; riders: Map<string, { m: any; key: string }>; zoneShapes: any[]; labels: Map<string, any>; clusters: any[]; cityMarks: any[]; trail: any | null; idle: any }>(
    { g: null, map: null, riders: new Map(), zoneShapes: [], labels: new Map(), clusters: [], cityMarks: [], trail: null, idle: null });
  const props = useRef(p); props.current = p;

  // Create the map once.
  useEffect(() => {
    let cancelled = false;
    const fail = () => props.current.onFail?.();
    window.addEventListener("selo-maps-failed", fail);
    loadGoogleMaps().then((g) => {
      if (cancelled || !el.current) return;
      const map = new g.Map(el.current, { center: { lat: -15.4167, lng: 28.2833 }, zoom: 12, mapTypeControl: false, streetViewControl: false, fullscreenControl: true,
        clickableIcons: false, gestureHandling: "greedy", styles: [{ featureType: "poi", stylers: [{ visibility: "off" }] }, { featureType: "transit", stylers: [{ visibility: "off" }] }] });
      st.current.g = g; st.current.map = map;
      let t: any = null;
      st.current.idle = map.addListener("idle", () => {
        clearTimeout(t);
        t = setTimeout(() => { const b = map.getBounds(); if (!b) return; const sw = b.getSouthWest(), ne = b.getNorthEast();
          props.current.onViewport({ bbox: [sw.lat(), sw.lng(), ne.lat(), ne.lng()].map((n: number) => n.toFixed(4)).join(","), zoom: map.getZoom() }); }, 400);
      });
      map.addListener("click", () => props.current.onSelect(null));
      fit(); drawZones(); drawRiders(); drawCountry(); drawTrail();
    }).catch(fail);
    return () => { cancelled = true; window.removeEventListener("selo-maps-failed", fail); };
  }, []);

  function fit() {
    const { map, g } = st.current; if (!map) return;
    const b = p.view === "city" && p.city ? zonesBounds(p.city, p.zones) : p.bounds ?? ZAMBIA;
    map.fitBounds(new g.LatLngBounds({ lat: b.south, lng: b.west }, { lat: b.north, lng: b.east }), 0);
  }
  useEffect(fit, [p.view, p.city?.id, p.zones.map((z) => z.id).join(","), p.bounds ? Object.values(p.bounds).join(",") : ""]);

  function drawZones() {
    const s = st.current; if (!s.map) return;
    s.zoneShapes.forEach((z) => z.setMap(null)); s.zoneShapes = [];
    s.labels.forEach((l) => l.setMap(null)); s.labels.clear();
    if (p.view !== "city") return;
    for (const z of p.zones) {
      const style = { strokeColor: COLORS.zone, strokeOpacity: z.is_active === false ? 0.3 : 0.7, strokeWeight: 1, fillColor: COLORS.zone, fillOpacity: 0.06, clickable: false, map: s.map };
      const paths = boundaryPaths(z.boundary_geojson);
      if (paths.length) s.zoneShapes.push(new s.g.Polygon({ ...style, paths }));
      else s.zoneShapes.push(new s.g.Circle({ ...style, center: z.centroid, radius: z.radius_m }));
      s.labels.set(z.id, new s.g.Marker({ position: z.centroid, map: s.map, clickable: false, zIndex: 1,
        icon: { path: "M0,0", strokeOpacity: 0 }, label: { text: labelText(z), fontSize: "11px", fontWeight: "600", color: "#7f1d1d" } }));
    }
  }
  const labelText = (z: MapZone) => { const c = p.zoneCounts[z.id]; const n = c ? c.active + c.on_delivery + c.inactive : 0; return n ? `${z.name} · ${n}` : z.name; };
  useEffect(drawZones, [p.view, p.zones]);
  useEffect(() => { st.current.labels.forEach((l, id) => { const z = p.zones.find((x) => x.id === id); if (z) l.setLabel({ ...l.getLabel(), text: labelText(z) }); }); }, [p.zoneCounts]);

  function drawRiders() {
    const s = st.current; if (!s.map) return;
    const now = Date.now(), seen = new Set<string>();
    for (const r of p.riders) {
      if (!Number.isFinite(r.lat) || !Number.isFinite(r.lng)) continue;
      seen.add(r.rider_id);
      const stale = isStale(r, now), sel = p.selected === r.rider_id;
      const key = `${r.lat},${r.lng},${r.status},${stale},${sel}`;
      const cur = s.riders.get(r.rider_id);
      if (cur && cur.key === key) continue;
      const icon = dot(s.g, COLORS[r.status], sel, stale);
      if (cur) { cur.m.setPosition({ lat: r.lat, lng: r.lng }); cur.m.setIcon(icon); cur.m.setZIndex(sel ? 1000 : r.status === "offline" ? 5 : 10); cur.key = key; continue; }
      const m = new s.g.Marker({ position: { lat: r.lat, lng: r.lng }, map: s.map, icon, title: r.name, zIndex: r.status === "offline" ? 5 : 10, optimized: true });
      m.addListener("click", () => props.current.onSelect(r.rider_id));
      s.riders.set(r.rider_id, { m, key });
    }
    for (const [id, x] of s.riders) if (!seen.has(id)) { x.m.setMap(null); s.riders.delete(id); }
  }
  useEffect(drawRiders, [p.riders, p.selected]);

  function drawCountry() {
    const s = st.current; if (!s.map) return;
    s.clusters.forEach((c) => c.setMap(null)); s.clusters = [];
    s.cityMarks.forEach((c) => c.setMap(null)); s.cityMarks = [];
    if (p.view !== "country") return;
    for (const c of p.clusters) {
      if (c.count === 1 && (s.map.getZoom() ?? 6) >= 9) continue;
      const color = c.on_delivery ? COLORS.on_delivery : c.active ? COLORS.online : COLORS.offline;
      const m = new s.g.Marker({ position: { lat: c.lat, lng: c.lng }, map: s.map, zIndex: 20, title: `${c.active} online · ${c.on_delivery} on delivery · ${c.inactive} inactive`,
        icon: { path: s.g.SymbolPath.CIRCLE, scale: 12 + Math.min(18, Math.sqrt(c.count) * 3), fillColor: color, fillOpacity: 0.85, strokeColor: "#fff", strokeWeight: 2 },
        label: { text: String(c.count), color: "#fff", fontWeight: "700", fontSize: "12px" } });
      m.addListener("click", () => { s.map.setCenter({ lat: c.lat, lng: c.lng }); s.map.setZoom(Math.min(14, (s.map.getZoom() ?? 6) + 3)); });
      s.clusters.push(m);
    }
    for (const c of p.cities) {
      const n = c.rider_counts ? c.rider_counts.active + c.rider_counts.on_delivery + c.rider_counts.inactive : 0;
      const m = new s.g.Marker({ position: c.centroid, map: s.map, zIndex: 30, title: `Open ${c.name} city view`,
        icon: { path: "M -6,-6 6,-6 6,6 -6,6 z", scale: 0.01, strokeOpacity: 0 },
        label: { text: `${c.name}${n ? ` (${n})` : ""}`, fontSize: "12px", fontWeight: "700", color: (c.is_active ?? c.isActive) ? "#111827" : "#6B7280", className: "gm-city" } });
      m.addListener("click", () => props.current.onCity(c.id));
      s.cityMarks.push(m);
    }
  }
  useEffect(drawCountry, [p.view, p.clusters, p.cities]);

  function drawTrail() {
    const s = st.current; if (!s.map) return;
    s.trail?.setMap(null); s.trail = null;
    if (p.trail?.length) s.trail = new s.g.Polyline({ path: p.trail, map: s.map, strokeColor: "#2563EB", strokeOpacity: 0.8, strokeWeight: 3 });
  }
  useEffect(drawTrail, [p.trail]);

  // Pan to a rider picked from the list.
  useEffect(() => {
    const r = p.riders.find((x) => x.rider_id === p.selected);
    if (r && st.current.map && !st.current.map.getBounds()?.contains({ lat: r.lat, lng: r.lng })) st.current.map.panTo({ lat: r.lat, lng: r.lng });
  }, [p.selected]);

  return <div ref={el} className="livemap-canvas" role="application" aria-label="Live rider map" />;
}
