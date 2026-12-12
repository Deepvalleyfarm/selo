/**
 * Zones & cities set-up per country: Country › City › Zone.
 *
 * 1. The countries are the ones already set up in the Global Franchise Control Centre (countries/{cc}), plus Zambia.
 * 2. Each country lists its main cities from a reference catalogue (Zambia: data/cities.json; the launch countries:
 *    data/main_cities.json). A catalogue city is only written to geoCities when someone adds it or a zone in it.
 * 3. Zones are added per city. A city (and its province) is active while it has at least one active zone.
 *
 * Nothing here opens a country: sign-up, SMS and payments still follow the country's operating status.
 */
import { FieldValue } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { onCall } from "../activity";
import { db } from "../config";
import citiesJson from "../data/cities.json";
import mainCitiesJson from "../data/main_cities.json";
import lusakaSeedJson from "../data/lusaka_zones_seed.json";
import { areaChain, inScope, requireScopedAdmin, visibleCities } from "../franchise/scope";
import { audit, requireAdmin } from "../util";
import { geohash, haversineM, normaliseName, slugify, type LL } from "./core";
import { bumpGeoVersion, geoData } from "./store";

export const HOME = "ZM";
const MAP_ROLES = ["operations", "dispatcher"] as const;
const ip = (r: { rawRequest: { ip?: string } }) => r.rawRequest.ip;

export type CatalogueCity = { key: string; name: string; region: string; centroid: LL; radiusM: number; neighbourhoods: string[] };

const ZM_CITIES = (citiesJson as { cities: { id: string; name: string; province: string; lat: number; lng: number; radiusKm: number; neighbourhoods?: string[] }[] }).cities;
const MAIN = (mainCitiesJson as { countries: Record<string, { name: string; region: string; lat: number; lng: number; radiusKm: number }[]> }).countries;

/** Zambia's provinces keep their seeded ids ("copperbelt-province"); elsewhere the id carries the country code. */
export const provinceIdFor = (cc: string, region: string) =>
  cc === HOME ? `${region.toLowerCase().replace(/[^a-z]+/g, "-")}-province` : `${cc.toLowerCase()}-${slugify(region || "main") || "main"}`;
/** Zambia's city ids are the gazetteer ids ("lusaka"); elsewhere the id carries the country code ("ke-nairobi"). */
export const cityIdFor = (cc: string, name: string) => {
  if (cc === HOME) { const g = ZM_CITIES.find((c) => normaliseName(c.name) === normaliseName(name)); if (g) return g.id; return slugify(name); }
  return `${cc.toLowerCase()}-${slugify(name)}`;
};

/** The main cities of a country, from the reference catalogue (centres approximate). Unknown countries: none. */
export function catalogueFor(cc: string): CatalogueCity[] {
  if (cc === HOME) return ZM_CITIES.map((c) => ({ key: c.id, name: c.name, region: `${c.province} Province`, centroid: { lat: c.lat, lng: c.lng }, radiusM: c.radiusKm * 1000,
    neighbourhoods: [...(c.neighbourhoods ?? [])] }));
  return (MAIN[cc] ?? []).map((c) => ({ key: cityIdFor(cc, c.name), name: c.name, region: c.region, centroid: { lat: c.lat, lng: c.lng }, radiusM: c.radiusKm * 1000, neighbourhoods: [] }));
}
const regionOf = (cc: string, c: CatalogueCity) => cc === HOME ? c.region.replace(/ Province$/, "") : c.region;

/** A zone centre must sit in its city's area: inside the city radius plus 25 km (peri-urban towns around a city). */
export const nearCity = (p: LL, city: { centroid: LL; radiusM: number }) => haversineM(p, city.centroid) <= city.radiusM + 25_000;

async function countryInfo(cc: string): Promise<{ code: string; name: string; operatingStatus: string }> {
  if (!/^[A-Z]{2}$/.test(cc)) throw new HttpsError("invalid-argument", "Choose a country.");
  const d = (await db.doc(`countries/${cc}`).get()).data();
  if (!d && cc !== HOME) throw new HttpsError("not-found", "Set the country up under Countries & tax first.");
  return { code: cc, name: d?.name ?? "Zambia", operatingStatus: d?.operatingStatus ?? (cc === HOME ? "active" : "planning") };
}

/** Best-effort place lookup (Geocoding API, cached, metered). null when Maps is off, capped or the place isn't found. */
export async function findPlace(text: string, cc: string): Promise<LL | null> {
  try {
    const [{ loadConfig }, { geocodeAddress }] = await Promise.all([import("../config"), import("../maps/client")]);
    const g = await geocodeAddress(text, await loadConfig(), cc);
    return g ? { lat: g.latitude, lng: g.longitude } : null;
  } catch { return null; }
}

export type Placed = "typed" | "corrected" | "seed" | "maps" | "city_area";
const LUSAKA_SEED = (lusakaSeedJson as { zones: { name: string; slug: string; centroid_lat: number; centroid_lng: number }[] }).zones;

/** A fixed point inside the city for a zone name (same name, same point): used when nothing better is known. */
export function spreadPoint(city: { centroid: LL; radiusM: number }, name: string): LL {
  let h = 2166136261; for (const ch of normaliseName(name)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  const ang = (h % 360) * (Math.PI / 180), km = (0.15 + ((h >>> 9) % 50) / 100) * Math.max(1, city.radiusM / 1000) * 0.6;
  const { lat, lng } = city.centroid;
  return { lat: +(lat + (km / 111) * Math.cos(ang)).toFixed(6), lng: +(lng + (km / (111 * Math.cos((lat * Math.PI) / 180))) * Math.sin(ang)).toFixed(6) };
}

/** Common typing slips: a missing minus sign, latitude and longitude swapped. */
export function correctTyped(p: LL, ok: (p: LL) => boolean): LL | null {
  if (ok(p)) return p;
  const tries: LL[] = [{ lat: -p.lat, lng: p.lng }, { lat: p.lng, lng: p.lat }, { lat: -p.lng, lng: p.lat }, { lat: p.lat, lng: -p.lng }, { lat: -p.lat, lng: -p.lng }];
  return tries.find(ok) ?? null;
}

/**
 * Pick a zone centre with no manual work: typed point (fixed if it's a slip) → known Lusaka zone → Maps → a point in
 * the city's area. Always returns a point that passes `ok`, so a zone can be activated straight away.
 */
export async function autoCentre(o: { name: string; city: { id: string; name: string; centroid: LL; radiusM: number }; cc: string; countryName: string;
  typed: LL | null; ok: (p: LL) => boolean }): Promise<{ centroid: LL; placed: Placed }> {
  const { name, city, cc, ok } = o;
  const fin = (p: LL | null) => p && Number.isFinite(p.lat) && Number.isFinite(p.lng) ? p : null;
  const typed = fin(o.typed);
  if (typed) { const c = correctTyped(typed, ok); if (c) return { centroid: c, placed: c === typed ? "typed" : "corrected" }; }
  if (cc === HOME && city.id === "lusaka") {
    const n = normaliseName(name), z = LUSAKA_SEED.find((z) => normaliseName(z.name) === n || z.slug === slugify(name));
    if (z && ok({ lat: z.centroid_lat, lng: z.centroid_lng })) return { centroid: { lat: z.centroid_lat, lng: z.centroid_lng }, placed: "seed" };
  }
  const m = fin(await findPlace(`${name}, ${city.name}, ${o.countryName}`, cc));
  if (m && nearCity(m, city) && ok(m)) return { centroid: { lat: +m.lat.toFixed(6), lng: +m.lng.toFixed(6) }, placed: "maps" };
  const s = spreadPoint(city, name);
  return { centroid: ok(s) ? s : { ...city.centroid }, placed: "city_area" };
}

/** A city (and its province) is active while it has at least one active zone. */
export async function syncCityActive(cityId: string) {
  const city = await db.doc(`geoCities/${cityId}`).get();
  if (!city.exists) return;
  const active = !(await db.collection("zones").where("cityId", "==", cityId).where("isActive", "==", true).limit(1).get()).empty;
  if (city.get("isActive") !== active) await city.ref.update({ isActive: active, updatedAt: FieldValue.serverTimestamp() });
  const pid = city.get("provinceId");
  if (!pid) return;
  const prov = await db.doc(`geoProvinces/${pid}`).get();
  if (!prov.exists) return;
  const provActive = active || !(await db.collection("geoCities").where("provinceId", "==", pid).where("isActive", "==", true).limit(1).get()).empty;
  if (prov.get("isActive") !== provActive) await prov.ref.update({ isActive: provActive });
}

/** Rider counts per zone (active = online or on a delivery). */
async function riderCounts() {
  const locs = await db.collection("riderLocations").select("status", "zoneId", "lastOnlineZoneId").limit(10_000).get();
  const per: Record<string, { active: number; inactive: number }> = {};
  for (const d of locs.docs) {
    const s = d.get("status"), on = s === "online" || s === "on_delivery";
    const z = on ? d.get("zoneId") : d.get("lastOnlineZoneId") ?? d.get("zoneId");
    if (!z) continue;
    const c = per[z] ??= { active: 0, inactive: 0 };
    if (on) c.active++; else c.inactive++;
  }
  return per;
}

/** Step 1: the countries to choose from, with how far each one's set-up has got. */
export const admin_geoCountries = onCall(async (req) => {
  const { scope } = await requireScopedAdmin(req, ...MAP_ROLES);
  const [snap, geo] = await Promise.all([db.collection("countries").get(), geoData()]);
  const docs = new Map(snap.docs.map((d) => [d.id, d.data()]));
  const codes = [HOME, ...[...docs.keys()].filter((c) => c !== HOME).sort((a, b) => String(docs.get(a)?.name ?? a).localeCompare(String(docs.get(b)?.name ?? b)))];
  const vis = visibleCities(scope, geo);
  const ccOf = (provinceId: string) => geo.provinces.find((p) => p.id === provinceId)?.countryCode ?? HOME;
  const out = codes.map((cc) => {
    const cities = geo.cities.filter((c) => ccOf(c.provinceId) === cc && (!vis || vis.has(c.id)));
    const zones = geo.zones.filter((z) => cities.some((c) => c.id === z.cityId));
    const d = docs.get(cc);
    return { code: cc, name: d?.name ?? (cc === HOME ? "Zambia" : cc), operating_status: d?.operatingStatus ?? (cc === HOME ? "active" : "planning"),
      main_cities: catalogueFor(cc).length, cities_listed: cities.length + catalogueFor(cc).filter((k) => !geo.cities.some((c) => c.id === k.key || (ccOf(c.provinceId) === cc && normaliseName(c.name) === normaliseName(k.name)))).length,
      cities_set_up: cities.length, cities_active: cities.filter((c) => c.isActive).length,
      zones: zones.length, zones_active: zones.filter((z) => z.isActive).length, visible: scope === null || inScope(scope, [`country:${cc}`]) || cities.length > 0 };
  }).filter((c) => c.visible).map(({ visible: _v, ...c }) => c);
  return { countries: out };
});

/** Step 2: a country's cities: the ones set up, then the main cities not added yet, each with its zones. */
export const admin_geoCountry = onCall(async (req) => {
  const { scope } = await requireScopedAdmin(req, ...MAP_ROLES);
  const cc = String(req.data?.countryCode ?? HOME).toUpperCase();
  const country = await countryInfo(cc);
  const [geo, per] = await Promise.all([geoData(), riderCounts()]);
  const vis = visibleCities(scope, geo);
  if (scope !== null && !inScope(scope, [`country:${cc}`]) && !geo.cities.some((c) => vis?.has(c.id) && geo.provinces.find((p) => p.id === c.provinceId)?.countryCode === cc))
    throw new HttpsError("permission-denied", "You don't have access to this country.");
  const provs = new Map(geo.provinces.filter((p) => (p.countryCode ?? HOME) === cc).map((p) => [p.id, p]));
  const stored = geo.cities.filter((c) => provs.has(c.provinceId) && (!vis || vis.has(c.id)));
  const cat = catalogueFor(cc);
  const zonesOf = (cityId: string) => geo.zones.filter((z) => z.cityId === cityId && (scope === null || inScope(scope, [`zone:${z.id}`, `city:${cityId}`, `province:${geo.cities.find((c) => c.id === cityId)?.provinceId}`, `country:${cc}`])))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((z) => ({ id: z.id, name: z.name, type: z.type, centroid: z.centroid, radius_m: z.radiusM, is_active: z.isActive, boundary_source: z.boundarySource,
      delivery_fee_tier: z.deliveryFeeTier ?? null, centre_approximate: z.centreApproximate === true, rider_counts: per[z.id] ?? { active: 0, inactive: 0 } }));
  const suggest = (name: string, zones: { name: string }[]) => {
    const have = new Set(zones.map((z) => normaliseName(z.name)));
    return (cat.find((c) => normaliseName(c.name) === normaliseName(name))?.neighbourhoods ?? []).filter((n) => !have.has(normaliseName(n)));
  };
  const cities = [
    ...stored.map((c) => { const zones = zonesOf(c.id); const k = cat.find((x) => x.key === c.id || normaliseName(x.name) === normaliseName(c.name));
      return { id: c.id, key: c.id, name: c.name, region: provs.get(c.provinceId)?.name ?? "", centroid: c.centroid, radius_m: c.radiusM, set_up: true, is_active: c.isActive,
        main: !!k, zones, suggestions: suggest(c.name, zones) }; }),
    ...(scope === null || inScope(scope, [`country:${cc}`]) ? cat.filter((k) => !geo.cities.some((c) => c.id === k.key) && !stored.some((c) => normaliseName(c.name) === normaliseName(k.name)))
      .map((k) => ({ id: null, key: k.key, name: k.name, region: k.region, centroid: k.centroid, radius_m: k.radiusM, set_up: false, is_active: false,
        main: true, zones: [], suggestions: k.neighbourhoods })) : []),
  ];
  // Main cities first (in catalogue order, i.e. largest first), then other cities by name.
  const rank = (c: { key: string; name: string }) => { const i = cat.findIndex((k) => k.key === c.key || normaliseName(k.name) === normaliseName(c.name)); return i < 0 ? 1e6 : i; };
  cities.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  return { country, cities, seeded: geo.provinces.length > 0 };
});

/**
 * Add a city to a country: a main city from the catalogue (by key or name), or another city by name with its centre
 * (typed, or found by name when Maps is on). Safe to repeat: an existing city is returned unchanged.
 */
export async function addCity(cc: string, d: Record<string, any>, by: string): Promise<{ id: string; created: boolean; name: string }> {
  const country = await countryInfo(cc);
  // Before anything is stored, the Zambian gazetteer stands in for every city; the first stored city would replace it.
  if ((await db.collection("geoCities").limit(1).get()).empty)
    throw new HttpsError("failed-precondition", "Seed the Zambia zones first (Zones & cities › Zambia › Seed), then add cities.");
  const cat = catalogueFor(cc);
  const name0 = String(d.name ?? "").trim().slice(0, 80);
  const k = cat.find((c) => (d.key && c.key === d.key) || (name0 && normaliseName(c.name) === normaliseName(name0)));
  const name = k?.name ?? name0;
  if (name.length < 2) throw new HttpsError("invalid-argument", "Enter the city name.");
  const id = k?.key ?? cityIdFor(cc, name);
  if (!id) throw new HttpsError("invalid-argument", "Enter the city name.");
  const ref = db.doc(`geoCities/${id}`);
  const existing = await ref.get();
  if (existing.exists) {
    const pcc = (await db.doc(`geoProvinces/${existing.get("provinceId")}`).get()).get("countryCode") ?? HOME;
    if (pcc !== cc) throw new HttpsError("already-exists", `A city with the id "${id}" already exists in another country.`);
    return { id, created: false, name: existing.get("name") };
  }
  let centroid: LL | null = k?.centroid ?? null;
  const lat = Number(d.lat), lng = Number(d.lng);
  if (!centroid && d.lat !== undefined && d.lat !== "" && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) centroid = { lat, lng };
  if (!centroid) centroid = await findPlace(`${name}, ${country.name}`, cc);
  if (!centroid) throw new HttpsError("failed-precondition", `Couldn't find ${name} on the map. Enter its centre (latitude and longitude).`);
  const region = (String(d.region ?? "").trim().replace(/ Province$/i, "") || (k ? regionOf(cc, k) : "")).slice(0, 60) || (cc === HOME ? "" : "Main");
  if (cc === HOME && !region) throw new HttpsError("invalid-argument", "Choose the province.");
  const radiusM = k?.radiusM ?? Math.round(Math.min(40, Math.max(3, Number(d.radiusKm) || 8)) * 1000);
  const provinceId = provinceIdFor(cc, region);
  const pref = db.doc(`geoProvinces/${provinceId}`);
  await db.runTransaction(async (tx) => {
    const [p, c] = await Promise.all([tx.get(pref), tx.get(ref)]);
    if (c.exists) return;
    if (!p.exists) tx.set(pref, { name: cc === HOME ? `${region} Province` : region, slug: provinceId, countryCode: cc, centroid, isActive: false, createdAt: FieldValue.serverTimestamp(), createdBy: by });
    tx.set(ref, { provinceId, name, slug: id, countryCode: cc, centroid, radiusM, defaultZoom: radiusM > 15_000 ? 11 : radiusM > 8_000 ? 12 : 13, isActive: false,
      geohash: geohash(centroid, 5), source: k ? "catalogue" : "manual", centreApproximate: true, createdAt: FieldValue.serverTimestamp(), createdBy: by });
  });
  await bumpGeoVersion();
  return { id, created: true, name };
}

export const admin_geoCityAdd = onCall(async (req) => {
  const a = requireAdmin(req, "operations");
  const cc = String(req.data?.countryCode ?? HOME).toUpperCase();
  const r = await addCity(cc, req.data ?? {}, a.uid);
  if (r.created) await audit(a, "geo.city_add", `geoCities/${r.id}`, null, { countryCode: cc, name: r.name }, ip(req));
  return r;
});

/**
 * Read-only pick lists for any admin screen: the countries set up on the platform and, per country, the cities and
 * zones from Zones & cities. Area-limited admins only get the cities and zones in their scope. Nothing is created.
 */
export const admin_geoOptions = onCall(async (req) => {
  const { scope } = await requireScopedAdmin(req);
  const [snap, geo] = await Promise.all([db.collection("countries").get(), geoData()]);
  const docs = new Map(snap.docs.map((d) => [d.id, d.data()]));
  const vis = visibleCities(scope, geo);
  const ccOf = (provinceId: string) => geo.provinces.find((p) => p.id === provinceId)?.countryCode ?? HOME;
  const cities = geo.cities.filter((c) => !vis || vis.has(c.id)).map((c) => {
    const zs = geo.zones.filter((z) => z.cityId === c.id && inScope(scope, areaChain(geo, { zoneId: z.id })))
      .sort((a, b) => a.name.localeCompare(b.name)).map((z) => ({ id: z.id, name: z.name, is_active: z.isActive === true }));
    return { id: c.id, name: c.name, country_code: ccOf(c.provinceId), province_id: c.provinceId,
      province: geo.provinces.find((p) => p.id === c.provinceId)?.name ?? null, is_active: c.isActive === true, zones: zs };
  }).sort((a, b) => a.name.localeCompare(b.name));
  const codes = [HOME, ...[...docs.keys()].filter((c) => c !== HOME)];
  const countries = codes.map((cc) => {
    const d = docs.get(cc), mine = cities.filter((c) => c.country_code === cc);
    return { code: cc, name: String(d?.name ?? (cc === HOME ? "Zambia" : cc)), currency: String(d?.currency ?? (cc === HOME ? "ZMW" : "")),
      operating_status: String(d?.operatingStatus ?? (cc === HOME ? "active" : "planning")), cities_active: mine.filter((c) => c.is_active).length };
  }).filter((c) => scope === null || cities.some((x) => x.country_code === c.code))
    .sort((a, b) => (a.code === HOME ? -1 : b.code === HOME ? 1 : a.name.localeCompare(b.name)));
  return { countries, cities };
});
