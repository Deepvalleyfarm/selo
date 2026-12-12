/**
 * In-memory zone index for this function instance. Loaded once, refreshed every 10 minutes, and sooner when an admin
 * changes a zone (geoMeta/state.version, checked at most every 30 s). A ping never scans the zones collection.
 */
import { FieldValue } from "firebase-admin/firestore";
import { db } from "../config";
import { CITIES } from "../parcel-rules";
import { buildIndex, resolveZone, type GeoCity, type GeoProvince, type GeoZone, type Geometry, type Resolution, type ZoneIndex, type ZoneType } from "./core";

const REFRESH_MS = 10 * 60_000, VERSION_CHECK_MS = 30_000;
export interface GeoData { index: ZoneIndex; zones: GeoZone[]; cities: GeoCity[]; provinces: GeoProvince[]; version: number }
let cache: { data: GeoData; loadedAt: number; checkedAt: number } | null = null;
let loading: Promise<GeoData> | null = null;

export function zoneFromDoc(id: string, d: Record<string, any>): GeoZone | null {
  const c = d.centroid ?? d.centre;
  if (!c || !Number.isFinite(c.lat) || !Number.isFinite(c.lng)) return null;
  let boundary: Geometry | null = null;
  if (typeof d.boundaryGeojson === "string" && d.boundaryGeojson) { try { boundary = JSON.parse(d.boundaryGeojson); } catch { boundary = null; } }
  const cityId = d.cityId ?? (String(d.city ?? "").toLowerCase() === "lusaka" ? "lusaka" : String(d.city ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-"));
  return { id, cityId, name: d.name ?? id, slug: d.slug ?? id, type: (d.type as ZoneType) ?? "suburb", centroid: { lat: c.lat, lng: c.lng },
    radiusM: Number(d.radiusM) || Math.round((Number(d.radiusKm) || 2.5) * 1000), boundary, boundarySource: d.boundarySource ?? "centroid_radius",
    isActive: d.isActive !== false, deliveryFeeTier: d.deliveryFeeTier ?? null, centreApproximate: d.centreApproximate === true };
}

/** Before the hierarchy is seeded, the platform's city gazetteer stands in, so riders still resolve to a city. */
const gazetteerCities = (): GeoCity[] => CITIES.map((c) => ({ id: c.id, provinceId: `${c.province.toLowerCase().replace(/[^a-z]+/g, "-")}-province`, name: c.name, slug: c.id,
  centroid: { lat: c.lat, lng: c.lng }, radiusM: c.radiusKm * 1000, defaultZoom: 12, isActive: c.id === "lusaka" }));

async function load(): Promise<GeoData> {
  const [zs, cs, ps, meta] = await Promise.all([db.collection("zones").get(), db.collection("geoCities").get(), db.collection("geoProvinces").get(), db.doc("geoMeta/state").get()]);
  const zones = zs.docs.map((d) => zoneFromDoc(d.id, d.data())).filter((z): z is GeoZone => !!z);
  const cities: GeoCity[] = cs.empty ? gazetteerCities() : cs.docs.map((d) => {
    const x = d.data();
    return { id: d.id, provinceId: x.provinceId, name: x.name, slug: x.slug ?? d.id, centroid: x.centroid, radiusM: Number(x.radiusM) || 10_000, defaultZoom: Number(x.defaultZoom) || 12, isActive: x.isActive !== false };
  });
  const provinces: GeoProvince[] = ps.docs.map((d) => ({ id: d.id, name: d.get("name"), slug: d.get("slug") ?? d.id, countryCode: d.get("countryCode") ?? "ZM", centroid: d.get("centroid"), isActive: d.get("isActive") !== false }));
  // Resolution uses every city (inactive ones too): a rider in Kitwe is "in Kitwe", not outside the service area.
  return { index: buildIndex(zones, cities), zones, cities, provinces, version: Number(meta.get("version") ?? 0) };
}

export async function geoData(force = false): Promise<GeoData> {
  const now = Date.now();
  if (cache && !force) {
    if (now - cache.loadedAt < REFRESH_MS && now - cache.checkedAt < VERSION_CHECK_MS) return cache.data;
    if (now - cache.loadedAt < REFRESH_MS) {
      cache.checkedAt = now;
      const v = Number((await db.doc("geoMeta/state").get().catch(() => null))?.get("version") ?? cache.data.version);
      if (v === cache.data.version) return cache.data;
    }
  }
  loading ??= load().then((data) => { cache = { data, loadedAt: Date.now(), checkedAt: Date.now() }; return data; }).finally(() => { loading = null; });
  return loading;
}

export const resolveZoneAt = async (lat: number, lng: number): Promise<Resolution> => resolveZone((await geoData()).index, lat, lng);

/** Active zones containing a point (boundary or radius), nearest first: dispatch offers an order to riders of any of them. */
export async function zonesContaining(p: { lat: number; lng: number }): Promise<GeoZone[]> {
  const { index } = await geoData();
  const { haversineM, pointInGeometry } = await import("./core");
  return index.zones.filter((z) => z.boundary ? pointInGeometry(p, z.boundary) : haversineM(p, z.centroid) <= z.radiusM)
    .sort((a, b) => haversineM(p, a.centroid) - haversineM(p, b.centroid));
}

/** Any zone or city change: other instances reload within 30 s. */
export async function bumpGeoVersion() {
  await db.doc("geoMeta/state").set({ version: FieldValue.increment(1), changedAt: FieldValue.serverTimestamp() }, { merge: true });
  cache = null;
}
export const _resetGeoCache = () => { cache = null; };
