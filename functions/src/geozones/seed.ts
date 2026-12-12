/**
 * Idempotent seed of the geographic hierarchy (upsert by slug) and the OSM / HDX boundary import.
 * Takes the Firestore handle as a parameter so the same code runs from the CLI (scripts/*.mjs), the admin callables
 * and the emulator tests. Running it twice changes nothing the second time.
 *
 * CENTROIDS ARE APPROXIMATE (±1–2 km): they are neighbourhood centre points, not surveyed boundaries. Every seeded
 * zone starts as boundary_source "centroid_radius"; real polygons come from `seed:import-zones <geojson>` later.
 */
import type { Firestore } from "firebase-admin/firestore";
import { FieldValue } from "firebase-admin/firestore";
import citiesJson from "../data/cities.json";
import seedJson from "../data/lusaka_zones_seed.json";
import { geohash, haversineM, looseName, normaliseName, slugify, validateGeometry, type BoundarySource, type Geometry, type ZoneType } from "./core";

type Gazetteer = { id: string; name: string; province: string; lat: number; lng: number; radiusKm: number };
const GAZ = (citiesJson as { cities: Gazetteer[] }).cities;
const gaz = (id: string) => GAZ.find((c) => c.id === id)!;

/** Provinces: Lusaka active; the others are placeholders so the Country view has a structure to extend. Centroids approximate. */
export const PROVINCES = [
  { slug: "lusaka-province", name: "Lusaka Province", lat: -15.4167, lng: 28.2833, isActive: true },
  { slug: "copperbelt-province", name: "Copperbelt Province", lat: -12.9, lng: 28.2, isActive: false },
  { slug: "southern-province", name: "Southern Province", lat: -16.6, lng: 26.9, isActive: false },
  { slug: "central-province", name: "Central Province", lat: -14.2, lng: 29.0, isActive: false },
  { slug: "eastern-province", name: "Eastern Province", lat: -13.4, lng: 32.1, isActive: false },
  { slug: "northern-province", name: "Northern Province", lat: -10.2, lng: 31.2, isActive: false },
];

/** Cities: Lusaka active; placeholders inactive. Coordinates from the platform's city gazetteer (Kasama: approximate). */
export const CITY_SEED = [
  { slug: "lusaka", province: "lusaka-province", ...pick("lusaka"), defaultZoom: 12, isActive: true },
  { slug: "kitwe", province: "copperbelt-province", ...pick("kitwe"), defaultZoom: 12, isActive: false },
  { slug: "ndola", province: "copperbelt-province", ...pick("ndola"), defaultZoom: 12, isActive: false },
  { slug: "livingstone", province: "southern-province", ...pick("livingstone"), defaultZoom: 13, isActive: false },
  { slug: "kabwe", province: "central-province", ...pick("kabwe"), defaultZoom: 13, isActive: false },
  { slug: "chipata", province: "eastern-province", ...pick("chipata"), defaultZoom: 13, isActive: false },
  { slug: "kasama", province: "northern-province", name: "Kasama", lat: -10.2129, lng: 31.1808, radiusM: 8_000, defaultZoom: 13, isActive: false },
];
function pick(id: string) { const c = gaz(id); return { name: c.name, lat: c.lat, lng: c.lng, radiusM: c.radiusKm * 1000 }; }

interface ZoneSeed { name: string; slug: string; type: ZoneType; lat: number; lng: number; radiusM: number; tier: string | null; areaGroup: string; estRoadKm: number | null; indicativeFeeZmw: number | null }

/** The supplied Lusaka table, plus peri-urban towns of Lusaka Province that have coordinates in the gazetteer. */
export function zoneSeed(): ZoneSeed[] {
  const s = seedJson as any;
  const list: ZoneSeed[] = s.zones.map((z: any) => ({ name: z.name, slug: z.slug, type: z.type, lat: z.centroid_lat, lng: z.centroid_lng, radiusM: z.radius_m,
    tier: z.delivery_fee_tier ?? null, areaGroup: z.area_group ?? "", estRoadKm: z.est_road_km_from_hub ?? null, indicativeFeeZmw: z.indicative_fee_zmw ?? null }));
  // Kafue and Chongwe: gazetteer centroids (approximate). Beyond the tier table (> 25 road km from the hub), so no tier.
  // TODO(geo): Luangwa has no sourced coordinates yet; "Chilanga District" is the same place as the Chilanga zone.
  for (const id of ["kafue", "chongwe"]) {
    const c = gaz(id), km = +(haversineM({ lat: -15.416, lng: 28.283 }, c) / 1000 * 1.3).toFixed(1);
    list.push({ name: c.name, slug: id, type: "peri_urban", lat: c.lat, lng: c.lng, radiusM: 3000, tier: null, areaGroup: "Peri-urban", estRoadKm: km, indicativeFeeZmw: null });
  }
  return list;
}

/** Order-insensitive equality (Firestore returns map keys in its own order). */
const stable = (v: unknown): unknown => Array.isArray(v) ? v.map(stable) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, stable((v as any)[k])])) : v;
const sameJson = (a: unknown, b: unknown) => JSON.stringify(stable(a ?? null)) === JSON.stringify(stable(b ?? null));

export interface SeedReport { provinces: number; cities: number; zonesCreated: string[]; zonesUpdated: string[]; zonesUnchanged: number; legacyLinked: string[] }

export async function seedGeoHierarchy(db: Firestore, by = "seed"): Promise<SeedReport> {
  const rep: SeedReport = { provinces: 0, cities: 0, zonesCreated: [], zonesUpdated: [], zonesUnchanged: 0, legacyLinked: [] };
  const batch = db.batch();
  for (const p of PROVINCES) {
    batch.set(db.doc(`geoProvinces/${p.slug}`), { name: p.name, slug: p.slug, countryCode: "ZM", centroid: { lat: p.lat, lng: p.lng }, isActive: p.isActive }, { merge: true });
    rep.provinces++;
  }
  const pricing = (seedJson as any).pricing;
  for (const c of CITY_SEED) {
    batch.set(db.doc(`geoCities/${c.slug}`), { provinceId: c.province, name: c.name, slug: c.slug, centroid: { lat: c.lat, lng: c.lng }, radiusM: c.radiusM,
      defaultZoom: c.defaultZoom, isActive: c.isActive, geohash: geohash({ lat: c.lat, lng: c.lng }, 5),
      ...(c.slug === "lusaka" ? { feeTiers: pricing.tiers, feeFormula: { baseZmw: pricing.base_fee_zmw, perKmZmw: pricing.per_km_zmw, hub: pricing.hub, roadFactor: pricing.road_distance_factor } } : {}) }, { merge: true });
    rep.cities++;
  }
  await batch.commit();

  // Existing zone docs (rider delivery zones): match by slug, then id, then name, so riders' activated zone ids keep working.
  const existing = (await db.collection("zones").get()).docs;
  const bySlug = new Map<string, FirebaseFirestore.QueryDocumentSnapshot>();
  for (const d of existing) {
    const city = d.get("cityId") ?? (normaliseName(d.get("city") ?? "") === "lusaka" ? "lusaka" : null);
    if (city !== "lusaka") continue;
    for (const k of [d.get("slug"), d.id, slugify(d.get("name") ?? ""), looseName(d.get("name") ?? "")]) if (k && !bySlug.has(k)) bySlug.set(k, d);
  }
  const used = new Set<string>();
  const writes: [FirebaseFirestore.DocumentReference, Record<string, unknown>, boolean][] = [];
  for (const z of zoneSeed()) {
    const doc = bySlug.get(z.slug) ?? bySlug.get(looseName(z.name));
    const cur = doc?.data() ?? {};
    const hasBoundary = !!cur.boundaryGeojson && cur.boundarySource && cur.boundarySource !== "centroid_radius";
    const centroid = hasBoundary ? cur.centroid : { lat: z.lat, lng: z.lng };
    const want: Record<string, unknown> = {
      cityId: "lusaka", provinceId: "lusaka-province", name: z.name, slug: z.slug, type: z.type, areaGroup: z.areaGroup,
      centroid, centre: centroid, radiusM: z.radiusM, radiusKm: z.radiusM / 1000, geohash: geohash(centroid, 7),
      boundarySource: hasBoundary ? cur.boundarySource : "centroid_radius", coordinatesApproximate: !hasBoundary,
      deliveryFeeTier: z.tier, estRoadKmFromHub: z.estRoadKm, indicativeFeeZmw: z.indicativeFeeZmw,
      city: "Lusaka", province: "Lusaka",
    };
    if (!doc) Object.assign(want, { isActive: true, boundaryGeojson: null, riderHubId: null, etaMinutes: null, createdAt: FieldValue.serverTimestamp() });
    const ref = doc?.ref ?? db.doc(`zones/${z.slug}`);
    used.add(ref.id);
    const changed = !doc || Object.entries(want).some(([k, v]) => !sameJson(cur[k], v));
    if (!changed) { rep.zonesUnchanged++; continue; }
    writes.push([ref, { ...want, updatedAt: FieldValue.serverTimestamp(), updatedBy: by }, !doc]);
    (doc ? rep.zonesUpdated : rep.zonesCreated).push(z.slug);
  }
  // Older Lusaka zones not in the table (e.g. market zones) join the hierarchy as they are.
  for (const d of existing) {
    if (used.has(d.id) || d.get("cityId")) continue;
    if (normaliseName(d.get("city") ?? "") !== "lusaka") continue;
    const c = d.get("centre") ?? d.get("centroid");
    if (!c) continue;
    writes.push([d.ref, { cityId: "lusaka", provinceId: "lusaka-province", slug: d.get("slug") ?? d.id, type: d.get("type") ?? "suburb", centroid: c,
      radiusM: d.get("radiusM") ?? Math.round((d.get("radiusKm") ?? 2.5) * 1000), boundarySource: d.get("boundarySource") ?? "centroid_radius", geohash: geohash(c, 7),
      coordinatesApproximate: true, updatedAt: FieldValue.serverTimestamp(), updatedBy: by }, false]);
    rep.legacyLinked.push(d.id);
  }
  for (let i = 0; i < writes.length; i += 400) {
    const b = db.batch();
    for (const [ref, data] of writes.slice(i, i + 400)) b.set(ref, data, { merge: true });
    await b.commit();
  }
  await db.doc("geoMeta/state").set({ version: FieldValue.increment(1), seededAt: FieldValue.serverTimestamp(), seedReport: rep }, { merge: true });
  return rep;
}

/* ------------------------------------------------------------------ boundary import */

export interface ImportReport {
  features: number; matched: { zone: string; feature: string; areaKm2: number }[];
  unmatched: { feature: string; geometry: string; suggestedCentroid?: { lat: number; lng: number } }[];
  rejected: { feature: string; zone?: string; reason: string }[];
  duplicates: { feature: string; zone: string }[];
  centroidHints: { zone: string; feature: string; lat: number; lng: number; offsetM: number }[];
  dryRun: boolean;
}

const featureName = (p: Record<string, any> | null | undefined) =>
  String(p?.name ?? p?.["name:en"] ?? p?.NAME ?? p?.Name ?? p?.ADM3_EN ?? p?.ADM2_EN ?? p?.WARD_NAME ?? p?.ward_name ?? "").trim();

/**
 * Reads an OSM (overpass-turbo export) or HDX GeoJSON FeatureCollection. Features are matched to existing zones by
 * normalised name (case, accents, apostrophes and punctuation ignored; "Compound"/"Township" suffixes too).
 * Matched polygons are validated (closed rings, no self-intersection, inside Zambia, within 10 km of the zone) and saved
 * as the zone boundary. Unmatched features only go to the report: nothing new is inserted.
 * OSM place nodes (points) can't be boundaries; when they match a zone they are reported as centroid hints.
 */
export async function importBoundaries(db: Firestore, fc: any, opts: { cityId?: string; source?: BoundarySource; dryRun?: boolean; by?: string; inArea?: (p: { lat: number; lng: number }) => boolean; areaName?: string } = {}): Promise<ImportReport> {
  const rep: ImportReport = { features: 0, matched: [], unmatched: [], rejected: [], duplicates: [], centroidHints: [], dryRun: !!opts.dryRun };
  if (!fc || fc.type !== "FeatureCollection" || !Array.isArray(fc.features)) throw new Error("Expected a GeoJSON FeatureCollection.");
  const cityId = opts.cityId ?? "lusaka";
  const zones = (await db.collection("zones").where("cityId", "==", cityId).get()).docs;
  const exact = new Map<string, FirebaseFirestore.QueryDocumentSnapshot>(), loose = new Map<string, FirebaseFirestore.QueryDocumentSnapshot>();
  for (const z of zones) { exact.set(normaliseName(z.get("name")), z); loose.set(looseName(z.get("name")), z); }
  const done = new Set<string>();
  const updates: [FirebaseFirestore.DocumentReference, Record<string, unknown>][] = [];
  for (const f of fc.features.slice(0, 5_000)) {
    rep.features++;
    const name = featureName(f?.properties);
    const g = f?.geometry;
    if (!name) { rep.rejected.push({ feature: "(no name)", reason: "feature has no name" }); continue; }
    const z = exact.get(normaliseName(name)) ?? loose.get(looseName(name));
    if (!z) { rep.unmatched.push({ feature: name, geometry: g?.type ?? "none", ...(g?.type === "Point" ? { suggestedCentroid: { lat: g.coordinates[1], lng: g.coordinates[0] } } : {}) }); continue; }
    const zc = z.get("centroid") ?? z.get("centre");
    if (g?.type === "Point") {
      const at = { lat: Number(g.coordinates?.[1]), lng: Number(g.coordinates?.[0]) };
      if (Number.isFinite(at.lat) && Number.isFinite(at.lng)) rep.centroidHints.push({ zone: z.id, feature: name, ...at, offsetM: Math.round(haversineM(at, zc)) });
      continue;
    }
    const v = opts.inArea ? validateGeometry(g, opts.inArea, opts.areaName) : validateGeometry(g);
    if (!v.ok) { rep.rejected.push({ feature: name, zone: z.id, reason: v.reason }); continue; }
    const off = haversineM(v.centroid, zc);
    if (off > 10_000) { rep.rejected.push({ feature: name, zone: z.id, reason: `polygon is ${(off / 1000).toFixed(1)} km from the zone (a different place with the same name?)` }); continue; }
    if (done.has(z.id)) { rep.duplicates.push({ feature: name, zone: z.id }); continue; }
    done.add(z.id);
    const centroid = { lat: +v.centroid.lat.toFixed(6), lng: +v.centroid.lng.toFixed(6) };
    updates.push([z.ref, { boundaryGeojson: JSON.stringify(v.geometry as Geometry), boundarySource: opts.source ?? "osm", areaM2: Math.round(v.areaM2),
      centroid, centre: centroid, geohash: geohash(centroid, 7), coordinatesApproximate: false, updatedAt: FieldValue.serverTimestamp(), updatedBy: opts.by ?? "import" }]);
    rep.matched.push({ zone: z.id, feature: name, areaKm2: +(v.areaM2 / 1e6).toFixed(2) });
  }
  if (!opts.dryRun && updates.length) {
    for (let i = 0; i < updates.length; i += 100) { const b = db.batch(); for (const [r, d] of updates.slice(i, i + 100)) b.set(r, d, { merge: true }); await b.commit(); }
    await db.doc("geoMeta/state").set({ version: FieldValue.increment(1) }, { merge: true });
  }
  await db.doc("geoMeta/lastImport").set({ at: FieldValue.serverTimestamp(), by: opts.by ?? "import", cityId, dryRun: !!opts.dryRun, features: rep.features,
    matched: rep.matched.length, rejected: rep.rejected.slice(0, 200), unmatched: rep.unmatched.slice(0, 300).map((u) => u.feature) });
  return rep;
}
