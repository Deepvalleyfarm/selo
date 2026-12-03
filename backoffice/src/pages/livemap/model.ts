/** Live map data model shared by the Google map, the fallback map and the side panel. */
export type MapStatus = "online" | "on_delivery" | "offline";
export interface MapRider {
  rider_id: string; name: string; phone_masked: string | null; vehicle: string | null; plate?: string | null; status: MapStatus;
  lat: number; lng: number; zone_id: string | null; city_id?: string | null; last_seen_at: string | null; is_last_known: boolean; last_online_at: string | null;
  stale?: boolean; heading?: number | null;
}
export interface MapZone { id: string; name: string; type: string; centroid: { lat: number; lng: number }; radius_m: number; is_active?: boolean;
  boundary_geojson: any | null; boundary_source?: string; rider_counts: { active: number; on_delivery: number; inactive: number } }
export interface MapCity { id: string; name: string; centroid: { lat: number; lng: number }; default_zoom: number; radius_m?: number; isActive?: boolean; is_active?: boolean;
  rider_counts?: { active: number; on_delivery: number; inactive: number } }
export interface Cluster { id: string; lat: number; lng: number; count: number; active: number; on_delivery: number; inactive: number }
export interface CityPayload { city: MapCity; zones: MapZone[]; riders: MapRider[]; next: string | null; at: string }
export interface CountryPayload { mode: "clusters" | "riders"; cities: MapCity[]; riders: MapRider[]; clusters: Cluster[]; at: string }
export type StatusFilter = "active" | "inactive" | "all";

export const ZAMBIA = { south: -18.1, west: 21.9, north: -8.2, east: 33.7 };
export const COLORS = { online: "#16A34A", on_delivery: "#2563EB", offline: "#9CA3AF", zone: "#CC0023" };
export const STALE_MS = 5 * 60_000;

/** RTDB live entry (map/city/{cityId}/{uid}): la, ln, s (o/d/x), z, t (unix s). */
export interface LiveEntry { la: number; ln: number; s: "o" | "d" | "x"; z: string | null; t: number }
export function applyLive(prev: MapRider | undefined, id: string, e: LiveEntry): MapRider {
  const status: MapStatus = e.s === "d" ? "on_delivery" : e.s === "o" ? "online" : "offline";
  const at = new Date(e.t * 1000).toISOString();
  const offline = status === "offline";
  return { ...(prev ?? { rider_id: id, name: "Rider", phone_masked: null, vehicle: null, last_online_at: null }), rider_id: id, status, lat: e.la, lng: e.ln, zone_id: e.z,
    is_last_known: offline, last_seen_at: offline ? prev?.last_seen_at ?? at : at, last_online_at: offline ? prev?.last_online_at ?? at : at, stale: false };
}

export const isActive = (s: MapStatus) => s !== "offline";
export const isStale = (r: MapRider, now = Date.now()) => isActive(r.status) && !!r.last_seen_at && now - Date.parse(r.last_seen_at) > STALE_MS;
export const keep = (r: MapRider, status: StatusFilter, zoneId: string, q: string) =>
  (status === "all" || (status === "active" ? isActive(r.status) : !isActive(r.status))) && (!zoneId || r.zone_id === zoneId) &&
  (!q || `${r.name} ${r.phone_masked ?? ""} ${r.rider_id} ${r.vehicle ?? ""}`.toLowerCase().includes(q.toLowerCase()));

export function ago(iso: string | null, now = Date.now()) {
  if (!iso) return "never";
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60); if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60); if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}
export const clock = (iso: string | null) => (iso ? new Date(iso).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" }) : "—");
export const statusLabel = (s: MapStatus) => (s === "on_delivery" ? "On delivery" : s === "online" ? "Online" : "Inactive");

/** Bounds of a city: centroid ± radius (fallback map and first Google view). */
export function cityBounds(c: MapCity) {
  const r = (c.radius_m ?? 15_000) / 111_000, k = Math.cos((c.centroid.lat * Math.PI) / 180);
  return { south: c.centroid.lat - r, north: c.centroid.lat + r, west: c.centroid.lng - r / k, east: c.centroid.lng + r / k };
}

/** Every outer ring of a zone boundary (Polygon / MultiPolygon) as [lat, lng] paths. */
export function boundaryPaths(g: any): { lat: number; lng: number }[][] {
  if (!g) return [];
  const polys = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
  return polys.map((p: number[][][]) => (p[0] ?? []).map(([lng, lat]) => ({ lat, lng })));
}

/** Bounds that show every zone of the city (circles and boundaries), padded; the city radius when it has no zones. */
export function zonesBounds(city: MapCity, zones: MapZone[]) {
  if (!zones.length) return cityBounds(city);
  let south = 90, north = -90, west = 180, east = -180;
  for (const z of zones) {
    const pts = boundaryPaths(z.boundary_geojson).flat();
    const r = z.radius_m / 111_000, k = Math.cos((z.centroid.lat * Math.PI) / 180);
    const box = pts.length ? pts : [{ lat: z.centroid.lat - r, lng: z.centroid.lng - r / k }, { lat: z.centroid.lat + r, lng: z.centroid.lng + r / k }];
    for (const p of box) { south = Math.min(south, p.lat); north = Math.max(north, p.lat); west = Math.min(west, p.lng); east = Math.max(east, p.lng); }
  }
  const padY = (north - south) * 0.08, padX = (east - west) * 0.08;
  return { south: south - padY, north: north + padY, west: west - padX, east: east + padX };
}
