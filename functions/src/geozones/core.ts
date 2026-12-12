/**
 * Geographic hierarchy (Country > Province > City > Zone) and rider zone resolution. Pure: no I/O, unit-tested.
 *
 * Storage (Firestore, named DB):
 *   geoProvinces/{slug}  { name, slug, countryCode: "ZM", centroid {lat,lng}, isActive }
 *   geoCities/{slug}     { provinceId, name, slug, centroid, radiusM, defaultZoom, isActive, feeTiers? }
 *   zones/{id}           the existing rider delivery zones, extended with cityId, slug, type, radiusM, boundaryGeojson
 *                        (GeoJSON geometry as a JSON string: Firestore can't hold nested arrays), boundarySource,
 *                        deliveryFeeTier, riderHubId, etaMinutes, geohash, areaM2. `centre` and `radiusKm` stay (dispatch reads them).
 *   riderLocations/{uid} latest position per rider (see ingest.ts); riderLocationHistory/{auto} with a 30-day TTL.
 */
import { geohash, haversineM, type LL } from "../maps/geo-math";

export type ZoneType = "CBD" | "suburb" | "township" | "compound" | "peri_urban";
export const ZONE_TYPES: ZoneType[] = ["CBD", "suburb", "township", "compound", "peri_urban"];
export type BoundarySource = "centroid_radius" | "osm" | "manual" | "official";
export type RiderMapStatus = "online" | "on_delivery" | "offline";

export type Ring = [number, number][]; // [lng, lat] as in GeoJSON
export type Geometry = { type: "Polygon"; coordinates: Ring[] } | { type: "MultiPolygon"; coordinates: Ring[][] };

export interface GeoProvince { id: string; name: string; slug: string; countryCode: string; centroid: LL; isActive: boolean }
export interface GeoCity { id: string; provinceId: string; name: string; slug: string; centroid: LL; radiusM: number; defaultZoom: number; isActive: boolean }
export interface GeoZone {
  id: string; cityId: string; name: string; slug: string; type: ZoneType; centroid: LL; radiusM: number;
  boundary: Geometry | null; boundarySource: BoundarySource; isActive: boolean; deliveryFeeTier?: string | null; centreApproximate?: boolean;
}

/** Zambia's bounding box: every imported polygon must lie inside it. */
export const ZAMBIA_BBOX = { minLat: -18.1, maxLat: -8.2, minLng: 21.9, maxLng: 33.7 };
export const inZambia = (p: LL) => p.lat >= ZAMBIA_BBOX.minLat && p.lat <= ZAMBIA_BBOX.maxLat && p.lng >= ZAMBIA_BBOX.minLng && p.lng <= ZAMBIA_BBOX.maxLng;

/** Default radius by zone type (seeded zones start as centroid + radius until real boundaries are imported). */
export const defaultRadiusM = (type: ZoneType, large = false) => type === "CBD" ? 1500 : type === "compound" || type === "township" ? 2000 : large || type === "peri_urban" ? 3000 : 2000;

/** "Ng'ombe", "NG’OMBE Compound", "ng-ombe" → "ngombe" (case, accents, apostrophes and punctuation removed). */
export const normaliseName = (s: string) => String(s ?? "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "")
  .replace(/['’`´]/g, "").replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
const GENERIC = /\b(compound|township|area|suburb|residential|neighbourhood|neighborhood|ward|settlement|location)\b/g;
/** Looser key: also drops generic words, so "Kanyama Compound" matches "Kanyama". */
export const looseName = (s: string) => normaliseName(s).replace(GENERIC, " ").replace(/\s+/g, "").trim();
export const slugify = (s: string) => normaliseName(s).replace(/ /g, "-");

/* ------------------------------------------------------------------ polygons */

const rings = (g: Geometry): Ring[][] => g.type === "Polygon" ? [g.coordinates] : g.coordinates;

function bboxOf(g: Geometry): [number, number, number, number] {
  let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
  for (const poly of rings(g)) for (const [x, y] of poly[0] ?? []) { a = Math.min(a, x); b = Math.min(b, y); c = Math.max(c, x); d = Math.max(d, y); }
  return [a, b, c, d];
}

const EPS = 1e-8; // degrees ≈ 1 mm: absorbs floating-point noise in coordinates
function onSegment(px: number, py: number, [ax, ay]: [number, number], [bx, by]: [number, number]) {
  const cross = (bx - ax) * (py - ay) - (by - ay) * (px - ax);
  const len = Math.hypot(bx - ax, by - ay) || 1;
  if (Math.abs(cross) / len > EPS) return false; // within ~1 mm of the line
  return px >= Math.min(ax, bx) - EPS && px <= Math.max(ax, bx) + EPS && py >= Math.min(ay, by) - EPS && py <= Math.max(ay, by) + EPS;
}

/** Ray casting. Points exactly on an edge count as inside (a rider on a boundary road still gets a zone). */
function inRing(p: LL, ring: Ring): boolean | "edge" {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (onSegment(p.lng, p.lat, ring[i], ring[j])) return "edge";
    if ((yi > p.lat) !== (yj > p.lat) && p.lng < ((xj - xi) * (p.lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function pointInGeometry(p: LL, g: Geometry): boolean {
  for (const poly of rings(g)) {
    const outer = inRing(p, poly[0] ?? []);
    if (!outer) continue;
    if (outer === "edge") return true;
    let hole = false;
    for (const h of poly.slice(1)) { const r = inRing(p, h); if (r === true) { hole = true; break; } }
    if (!hole) return true;
  }
  return false;
}

/** Area in m² (local equirectangular projection; accurate enough at city scale to pick the smaller of two zones). */
export function areaM2(g: Geometry): number {
  let total = 0;
  for (const poly of rings(g)) poly.forEach((ring, idx) => {
    if (ring.length < 3) return;
    const lat0 = ring[0][1], k = Math.cos((lat0 * Math.PI) / 180) * 111_320, M = 110_574;
    let s = 0;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) s += (ring[j][0] * k) * (ring[i][1] * M) - (ring[i][0] * k) * (ring[j][1] * M);
    total += (idx === 0 ? 1 : -1) * Math.abs(s / 2);
  });
  return Math.max(0, total);
}

export function centroidOf(g: Geometry): LL {
  const outer = rings(g).map((p) => p[0]).sort((a, b) => b.length - a.length)[0] ?? [];
  const pts = outer.slice(0, -1);
  const n = pts.length || 1;
  return { lat: pts.reduce((s, p) => s + p[1], 0) / n, lng: pts.reduce((s, p) => s + p[0], 0) / n };
}

function segmentsCross(a: [number, number], b: [number, number], c: [number, number], d: [number, number]) {
  const o = (p: [number, number], q: [number, number], r: [number, number]) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0;
}

export type PolygonCheck = { ok: true; geometry: Geometry; areaM2: number; centroid: LL } | { ok: false; reason: string };

/** Closed rings of ≥ 4 positions, finite numbers, no self-intersection, non-zero area, every vertex inside the area (Zambia by default). */
export function validateGeometry(raw: unknown, inArea: (p: LL) => boolean = inZambia, areaName = "Zambia"): PolygonCheck {
  const g = raw as Geometry | null;
  if (!g || (g.type !== "Polygon" && g.type !== "MultiPolygon") || !Array.isArray(g.coordinates)) return { ok: false, reason: "not a Polygon or MultiPolygon" };
  const polys = rings(g);
  if (!polys.length) return { ok: false, reason: "no rings" };
  let vertices = 0;
  for (const poly of polys) {
    if (!Array.isArray(poly) || !poly.length) return { ok: false, reason: "empty polygon" };
    for (const ring of poly) {
      if (!Array.isArray(ring) || ring.length < 4) return { ok: false, reason: "ring has fewer than 4 positions" };
      for (const pos of ring) {
        if (!Array.isArray(pos) || !Number.isFinite(pos[0]) || !Number.isFinite(pos[1])) return { ok: false, reason: "invalid coordinate" };
        if (!inArea({ lng: pos[0], lat: pos[1] })) return { ok: false, reason: `coordinate outside ${areaName} (${pos[1]}, ${pos[0]})` };
      }
      const [f, l] = [ring[0], ring[ring.length - 1]];
      if (f[0] !== l[0] || f[1] !== l[1]) return { ok: false, reason: "ring is not closed" };
      vertices += ring.length;
      if (ring.length <= 2_000) for (let i = 0; i < ring.length - 1; i++) for (let j = i + 2; j < ring.length - 1; j++) {
        if (i === 0 && j === ring.length - 2) continue; // first and last edges share the closing vertex
        if (segmentsCross(ring[i], ring[i + 1], ring[j], ring[j + 1])) return { ok: false, reason: "ring intersects itself" };
      }
    }
  }
  if (vertices > 20_000) return { ok: false, reason: "too many vertices (simplify the boundary first)" };
  const a = areaM2(g);
  if (a < 1_000) return { ok: false, reason: "area is (almost) zero" };
  return { ok: true, geometry: g, areaM2: a, centroid: centroidOf(g) };
}

/* ------------------------------------------------------------------ resolution */

export interface ZoneIndex {
  zones: (GeoZone & { areaM2: number; bbox: [number, number, number, number] | null })[];
  cities: GeoCity[];
  grid: Map<string, number[]>;
}
const CELL = 0.05; // ≈ 5.5 km grid cells
const cellKey = (lat: number, lng: number) => `${Math.floor(lat / CELL)}:${Math.floor(lng / CELL)}`;

/** Builds the in-memory index (grid buckets by bounding box) once per refresh; each ping then checks a handful of zones. */
export function buildIndex(zones: GeoZone[], cities: GeoCity[]): ZoneIndex {
  const list = zones.filter((z) => z.isActive).map((z) => {
    const bbox = z.boundary ? bboxOf(z.boundary) : null;
    return { ...z, areaM2: z.boundary ? areaM2(z.boundary) : Math.PI * z.radiusM ** 2, bbox };
  });
  const grid = new Map<string, number[]>();
  list.forEach((z, i) => {
    const dLat = z.radiusM / 110_574, dLng = z.radiusM / (111_320 * Math.cos((z.centroid.lat * Math.PI) / 180));
    const [minLng, minLat, maxLng, maxLat] = z.bbox ?? [z.centroid.lng - dLng, z.centroid.lat - dLat, z.centroid.lng + dLng, z.centroid.lat + dLat];
    for (let a = Math.floor(minLat / CELL); a <= Math.floor(maxLat / CELL); a++)
      for (let b = Math.floor(minLng / CELL); b <= Math.floor(maxLng / CELL); b++) {
        const k = `${a}:${b}`; grid.set(k, [...(grid.get(k) ?? []), i]);
      }
  });
  return { zones: list, cities, grid };
}

export type Resolution = { zoneId: string | null; cityId: string; method: "polygon" | "radius" | "city" } | null;

/**
 * 1. A zone boundary containing the point (smallest area wins when boundaries overlap).
 * 2. Else the nearest centroid-and-radius zone within its radius.
 * 3. Else the nearest city within the city's radius (zone unknown).
 * 4. Else null: "Outside service area".
 */
export function resolveZone(idx: ZoneIndex, lat: number, lng: number): Resolution {
  const p = { lat, lng };
  const cands = (idx.grid.get(cellKey(lat, lng)) ?? []).map((i) => idx.zones[i]);
  const inside = cands.filter((z) => z.boundary && z.bbox && lng >= z.bbox[0] - EPS && lng <= z.bbox[2] + EPS && lat >= z.bbox[1] - EPS && lat <= z.bbox[3] + EPS && pointInGeometry(p, z.boundary))
    .sort((a, b) => a.areaM2 - b.areaM2);
  if (inside[0]) return { zoneId: inside[0].id, cityId: inside[0].cityId, method: "polygon" };
  const near = cands.filter((z) => !z.boundary).map((z) => ({ z, d: haversineM(p, z.centroid) })).filter((x) => x.d <= x.z.radiusM).sort((a, b) => a.d - b.d)[0];
  if (near) return { zoneId: near.z.id, cityId: near.z.cityId, method: "radius" };
  const city = idx.cities.map((c) => ({ c, d: haversineM(p, c.centroid) })).filter((x) => x.d <= x.c.radiusM).sort((a, b) => a.d - b.d)[0];
  if (city) return { zoneId: null, cityId: city.c.id, method: "city" };
  return null;
}

/* ------------------------------------------------------------------ ingestion rules */

export const PING_RULES = { onDeliverySec: 10, onlineSec: 30, graceSec: 3, maxAccuracyM: 200, offlineAfterSec: 120, staleAfterSec: 300 };

/** Rider's map status from duty presence: on a job beats online; off duty is offline. */
export const mapStatus = (presence: { isOnline?: boolean; activeCount?: number } | undefined): RiderMapStatus =>
  (presence?.activeCount ?? 0) > 0 ? "on_delivery" : presence?.isOnline ? "online" : "offline";

/**
 * Whether a ping should be written. At most one write per 10 s on a delivery and per 30 s while online. A few seconds of
 * grace absorb network jitter, because the app sends every 30 s: without it every other on-time ping would be dropped.
 */
export function acceptPing(lastAcceptedMs: number | null, nowMs: number, status: RiderMapStatus, rules = PING_RULES) {
  if (!lastAcceptedMs) return true;
  const min = (status === "on_delivery" ? rules.onDeliverySec : rules.onlineSec) - rules.graceSec;
  return nowMs - lastAcceptedMs >= min * 1000;
}

/* ------------------------------------------------------------------ clustering */

export interface MapPoint { id: string; lat: number; lng: number; status: RiderMapStatus }
export interface Cluster { id: string; lat: number; lng: number; count: number; active: number; on_delivery: number; inactive: number }

/** Server-side grid clustering: ≈ 64 px cells at the requested zoom, so the payload stays small on 3G. */
export function clusterPoints(points: MapPoint[], zoom: number): Cluster[] {
  const deg = (360 / (256 * 2 ** Math.max(0, Math.min(22, zoom)))) * 64;
  const cells = new Map<string, Cluster & { sLat: number; sLng: number }>();
  for (const p of points) {
    const k = `${Math.floor(p.lat / deg)}:${Math.floor(p.lng / deg)}`;
    const c = cells.get(k) ?? { id: `z${zoom}:${k}`, lat: 0, lng: 0, count: 0, active: 0, on_delivery: 0, inactive: 0, sLat: 0, sLng: 0 };
    c.count++; c.sLat += p.lat; c.sLng += p.lng;
    if (p.status === "online") c.active++; else if (p.status === "on_delivery") c.on_delivery++; else c.inactive++;
    cells.set(k, c);
  }
  return [...cells.values()].map(({ sLat, sLng, ...c }) => ({ ...c, lat: +(sLat / c.count).toFixed(5), lng: +(sLng / c.count).toFixed(5) }));
}

export const inBbox = (p: LL, b: { south: number; west: number; north: number; east: number }) => p.lat >= b.south && p.lat <= b.north && p.lng >= b.west && p.lng <= b.east;
export const parseBbox = (raw: unknown) => {
  const v = String(raw ?? "").split(",").map(Number);
  if (v.length !== 4 || v.some((n) => !Number.isFinite(n))) return null;
  const [south, west, north, east] = v;
  return south < north && west < east ? { south, west, north, east } : null;
};

export { geohash, haversineM };
export type { LL };
