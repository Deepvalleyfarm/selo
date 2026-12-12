import { useEffect, useMemo, useRef, useState, type PointerEvent, type WheelEvent } from "react";
import { boundaryPaths, COLORS, isStale, ZAMBIA, zonesBounds, type MapZone } from "./model";
import type { LiveMapProps } from "./GoogleLiveMap";

type Bounds = { south: number; west: number; north: number; east: number };
const W = 1000, H = 640;

/**
 * Built-in map used when Google Maps isn't configured (no browser key) or Google rejects the key. Same props as the
 * Google renderer: zones as polygons or circles, riders as dots, country clusters, city labels and the trail.
 * Drag to pan, wheel or the +/- buttons to zoom.
 */
export default function SvgLiveMap(p: LiveMapProps) {
  const zoneKey = p.zones.map((z) => z.id).join(",");
  const bKey = p.bounds ? Object.values(p.bounds).join(",") : "";
  const base = useMemo<Bounds>(() => (p.view === "city" && p.city ? zonesBounds(p.city, p.zones) : p.bounds ?? ZAMBIA), [p.view, p.city?.id, zoneKey, bKey]);
  const [b, setB] = useState<Bounds>(base);
  useEffect(() => setB(base), [base]);
  const drag = useRef<{ x: number; y: number; b: Bounds } | null>(null);
  const svg = useRef<SVGSVGElement>(null);

  // Equirectangular projection fitted to the box (longitude scaled by cos(latitude) so shapes keep their proportions).
  const k = Math.cos((((b.north + b.south) / 2) * Math.PI) / 180);
  const spanX = (b.east - b.west) * k, spanY = b.north - b.south;
  const scale = Math.min(W / spanX, H / spanY);
  const ox = (W - spanX * scale) / 2, oy = (H - spanY * scale) / 2;
  const x = (lng: number) => ox + (lng - b.west) * k * scale;
  const y = (lat: number) => oy + (b.north - lat) * scale;
  const metres = (m: number) => (m / 111_000) * scale;
  const zoomLevel = Math.round(Math.log2(360 / Math.max(1e-6, b.east - b.west)) + 1);

  // Report the viewport (bbox "south,west,north,east" + an approximate Google zoom) like the Google map does.
  useEffect(() => {
    const t = setTimeout(() => p.onViewport({ bbox: [b.south, b.west, b.north, b.east].map((n) => n.toFixed(4)).join(","), zoom: zoomLevel }), 400);
    return () => clearTimeout(t);
  }, [b.south, b.west, b.north, b.east]);

  const zoom = (f: number, cx = W / 2, cy = H / 2) => setB((cur) => {
    const lng = cur.west + ((cx - ox) / scale) / k, lat = cur.north - (cy - oy) / scale;
    const w = (cur.east - cur.west) * f, h = (cur.north - cur.south) * f;
    if (w < 0.004 || w > 30) return cur;
    const fx = (lng - cur.west) / (cur.east - cur.west), fy = (cur.north - lat) / (cur.north - cur.south);
    return { west: lng - w * fx, east: lng + w * (1 - fx), north: lat + h * fy, south: lat - h * (1 - fy) };
  });
  const toSvg = (e: { clientX: number; clientY: number }) => {
    const r = svg.current!.getBoundingClientRect();
    return { sx: ((e.clientX - r.left) / r.width) * W, sy: ((e.clientY - r.top) / r.height) * H };
  };
  const onWheel = (e: WheelEvent) => { const { sx, sy } = toSvg(e); zoom(e.deltaY > 0 ? 1.25 : 0.8, sx, sy); };
  const onDown = (e: PointerEvent) => { drag.current = { x: e.clientX, y: e.clientY, b }; };
  const onMove = (e: PointerEvent) => {
    const d = drag.current; if (!d) return;
    const r = svg.current!.getBoundingClientRect();
    const dx = ((e.clientX - d.x) / r.width) * W / scale / k, dy = ((e.clientY - d.y) / r.height) * H / scale;
    if (Math.abs(e.clientX - d.x) + Math.abs(e.clientY - d.y) > 3) (svg.current as any).dragged = true;
    setB({ west: d.b.west - dx, east: d.b.east - dx, north: d.b.north + dy, south: d.b.south + dy });
  };
  const onUp = () => { drag.current = null; setTimeout(() => { if (svg.current) (svg.current as any).dragged = false; }, 0); };
  const clicked = (f: () => void) => () => { if (!(svg.current as any)?.dragged) f(); };

  const zonePath = (z: MapZone) => boundaryPaths(z.boundary_geojson).map((ring) => "M" + ring.map((pt) => `${x(pt.lng).toFixed(1)},${y(pt.lat).toFixed(1)}`).join("L") + "Z").join(" ");
  const now = Date.now();
  const count = (id: string) => { const c = p.zoneCounts[id]; return c ? c.active + c.on_delivery + c.inactive : 0; };

  return <div className="livemap-canvas svgmap">
    <svg ref={svg} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid meet" role="application" aria-label="Live rider map"
      onWheel={onWheel} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerLeave={onUp}
      onClick={(e) => { if (e.target === svg.current && !(svg.current as any).dragged) p.onSelect(null); }}>
      {p.view === "city" && p.zones.map((z) => {
        const d = zonePath(z);
        const style = { fill: COLORS.zone, fillOpacity: 0.06, stroke: COLORS.zone, strokeOpacity: z.is_active === false ? 0.3 : 0.7, strokeWidth: 1 };
        return <g key={z.id} pointerEvents="none">
          {d ? <path d={d} {...style} /> : <circle cx={x(z.centroid.lng)} cy={y(z.centroid.lat)} r={metres(z.radius_m)} {...style} />}
          <text x={x(z.centroid.lng)} y={y(z.centroid.lat)} textAnchor="middle" className="svgmap-zone">{z.name}{count(z.id) ? ` · ${count(z.id)}` : ""}</text>
        </g>;
      })}
      {p.trail && p.trail.length > 1 && <polyline points={p.trail.map((t) => `${x(t.lng)},${y(t.lat)}`).join(" ")} fill="none" stroke="#2563EB" strokeOpacity={0.8} strokeWidth={3} />}
      {p.view === "country" && p.clusters.map((c) => {
        const color = c.on_delivery ? COLORS.on_delivery : c.active ? COLORS.online : COLORS.offline;
        return <g key={c.id} className="svgmap-hit" onClick={clicked(() => setB({ west: c.lng - 0.15, east: c.lng + 0.15, north: c.lat + 0.1, south: c.lat - 0.1 }))}>
          <title>{`${c.active} online · ${c.on_delivery} on delivery · ${c.inactive} inactive`}</title>
          <circle cx={x(c.lng)} cy={y(c.lat)} r={12 + Math.min(18, Math.sqrt(c.count) * 3)} fill={color} fillOpacity={0.85} stroke="#fff" strokeWidth={2} />
          <text x={x(c.lng)} y={y(c.lat) + 4} textAnchor="middle" className="svgmap-count">{c.count}</text>
        </g>;
      })}
      {p.view === "country" && p.cities.map((c) => {
        const n = c.rider_counts ? c.rider_counts.active + c.rider_counts.on_delivery + c.rider_counts.inactive : 0;
        return <text key={c.id} x={x(c.centroid.lng)} y={y(c.centroid.lat) - 20} textAnchor="middle" className={`svgmap-city${(c.is_active ?? c.isActive) ? "" : " off"}`}
          onClick={clicked(() => p.onCity(c.id))}><title>{`Open ${c.name} city view`}</title>{c.name}{n ? ` (${n})` : ""}</text>;
      })}
      {p.riders.filter((r) => Number.isFinite(r.lat) && Number.isFinite(r.lng)).map((r) => {
        const sel = p.selected === r.rider_id, stale = isStale(r, now);
        return <circle key={r.rider_id} className="svgmap-hit" cx={x(r.lng)} cy={y(r.lat)} r={sel ? 9 : 6.5} fill={COLORS[r.status]}
          stroke={stale ? "#F59E0B" : "#fff"} strokeWidth={stale ? 3 : 2} onClick={clicked(() => p.onSelect(r.rider_id))}><title>{r.name}</title></circle>;
      })}
    </svg>
    <div className="svgmap-zoom">
      <button type="button" aria-label="Zoom in" onClick={() => zoom(0.7)}>+</button>
      <button type="button" aria-label="Zoom out" onClick={() => zoom(1.4)}>−</button>
      <button type="button" aria-label="Reset view" onClick={() => setB(base)}>⟲</button>
    </div>
    <div className="svgmap-note">Built-in map (no street detail). Add a Google Maps browser key to show streets.</div>
  </div>;
}
