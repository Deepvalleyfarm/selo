/**
 * Geo hierarchy + live map API for the back office (admins with operations or dispatcher roles; super admins always).
 * Callables follow the platform convention; the REST paths in the spec map to them:
 *   GET /admin/geo/hierarchy                      → admin_geoHierarchy
 *   GET /admin/map/city/:cityId?status&zoneId      → admin_mapCity { cityId, status, zoneId, bbox, after, limit }
 *   GET /admin/map/country?cityIds&status          → admin_mapCountry { cityIds, status, bbox, zoom }
 *   GET /admin/riders/:id/location-trail?from&to   → admin_riderTrail { riderId, from, to }
 *   phone reveal (audited)                         → admin_revealRiderPhone { riderId }
 *   seed / import / zone edits                     → admin_geoSeed, admin_geoImportBoundaries, admin_geoSaveZone
 * Realtime: RTDB map/city/{cityId} (≈ map:city:{cityId}) and map/country (≈ map:country), see ingest.ts.
 */
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { onCall } from "../activity";
import { db } from "../config";
import { audit, requireAdmin } from "../util";
import { areaChain, assertInScope, cityAccess, inScope, requireScopedAdmin, visibleCities } from "../franchise/scope";
import { clusterPoints, defaultRadiusM, geohash, inBbox, inZambia, parseBbox, PING_RULES, slugify, validateGeometry, ZONE_TYPES, type RiderMapStatus, type ZoneType } from "./core";
import { countrySnapshot, sweepRiderLocations } from "./ingest";
import { importBoundaries, seedGeoHierarchy } from "./seed";
import { bumpGeoVersion, geoData } from "./store";
import { autoCentre, HOME, nearCity, syncCityActive, type Placed } from "./countries";

const MAP_ROLES = ["operations", "dispatcher"] as const;
const ip = (r: { rawRequest: { ip?: string } }) => r.rawRequest.ip;
const iso = (t: any) => (t?.toDate ? t.toDate().toISOString() : null);
type StatusFilter = "active" | "inactive" | "all";
const statusFilter = (v: unknown): StatusFilter => (v === "active" || v === "inactive" ? v : "all");
const isActiveStatus = (s: RiderMapStatus) => s === "online" || s === "on_delivery";

/** Map payload for one rider: active riders at their current position, inactive ones at the last online position. */
export function riderView(id: string, x: Record<string, any>, nowMs = Date.now()) {
  const status = (x.status ?? "offline") as RiderMapStatus;
  const lastKnown = !isActiveStatus(status);
  const lat = lastKnown ? x.lastOnlineLat ?? x.lat : x.lat, lng = lastKnown ? x.lastOnlineLng ?? x.lng : x.lng;
  const seen = (x.lastSeenAt as Timestamp | undefined)?.toMillis?.() ?? null;
  return { rider_id: id, name: x.card?.name ?? "Rider", phone_masked: x.card?.phoneMasked ?? null, vehicle: x.card?.vehicle ?? null, plate: x.card?.plate ?? null,
    status, lat, lng, zone_id: (lastKnown ? x.lastOnlineZoneId : x.zoneId) ?? null, city_id: (lastKnown ? x.lastOnlineCityId : x.cityId) ?? null,
    last_seen_at: iso(x.lastSeenAt), is_last_known: lastKnown, last_online_at: iso(x.lastOnlineAt),
    stale: !lastKnown && seen != null && nowMs - seen > PING_RULES.staleAfterSec * 1000, heading: lastKnown ? null : x.heading ?? null };
}

/** Rider counts per zone (active = online, on_delivery, inactive), from one projection read cached for 15 s. */
let countsCache: { at: number; data: Awaited<ReturnType<typeof countrySnapshot>> } | null = null;
async function snapshot() {
  if (countsCache && Date.now() - countsCache.at < 15_000) return countsCache.data;
  const data = await countrySnapshot();
  countsCache = { at: Date.now(), data };
  return data;
}

/** A rider is in an admin's area when their current (or last online) zone/city is. */
async function assertRiderInScope(scope: string[] | null, riderId: string) {
  if (scope === null) return;
  const l = (await db.doc(`riderLocations/${riderId}`).get()).data() ?? {};
  const off = l.status === "offline";
  assertInScope(scope, areaChain(await geoData(), { zoneId: (off ? l.lastOnlineZoneId : l.zoneId) ?? l.zoneId ?? null, cityId: (off ? l.lastOnlineCityId : l.cityId) ?? l.cityId ?? null }), "this rider");
}

export const admin_geoHierarchy = onCall(async (req) => {
  const { scope } = await requireScopedAdmin(req, ...MAP_ROLES);
  const [geo, locs] = await Promise.all([geoData(), db.collection("riderLocations").select("status", "zoneId", "lastOnlineZoneId", "cityId").limit(10_000).get()]);
  // Area-limited admins see only the provinces, cities and zones in their scope.
  const vis = (z: { id: string; cityId: string }) => inScope(scope, areaChain(geo, { zoneId: z.id }));
  const zones = geo.zones.filter(vis), cityIds = visibleCities(scope, geo);
  // Optional country: only that country's provinces and cities (the same Country › City set-up as Zones & cities).
  const cc = /^[A-Z]{2}$/.test(String(req.data?.countryCode ?? "")) ? String(req.data.countryCode) : null;
  const ccOf = (provinceId: string) => geo.provinces.find((p) => p.id === provinceId)?.countryCode ?? HOME;
  const cities = geo.cities.filter((c) => (!cityIds || cityIds.has(c.id)) && (!cc || ccOf(c.provinceId) === cc));
  const provinces = geo.provinces.filter((p) => (!cc || p.countryCode === cc) && (scope === null || cities.some((c) => c.provinceId === p.id)));
  const per: Record<string, { active: number; inactive: number }> = {};
  for (const d of locs.docs) {
    const s = d.get("status") as RiderMapStatus, z = isActiveStatus(s) ? d.get("zoneId") : d.get("lastOnlineZoneId") ?? d.get("zoneId");
    if (!z) continue; const c = per[z] ??= { active: 0, inactive: 0 };
    if (isActiveStatus(s)) c.active++; else c.inactive++;
  }
  const zoneOut = (cityId: string) => zones.filter((z) => z.cityId === cityId).sort((a, b) => a.name.localeCompare(b.name))
    .map((z) => ({ id: z.id, name: z.name, type: z.type, centroid: z.centroid, radius_m: z.radiusM, is_active: z.isActive, boundary_source: z.boundarySource,
      delivery_fee_tier: z.deliveryFeeTier ?? null, rider_counts: per[z.id] ?? { active: 0, inactive: 0 } }));
  const cityOut = (provinceId: string | null) => cities.filter((c) => (provinceId ? c.provinceId === provinceId : !provinces.some((p) => p.id === c.provinceId)))
    .map((c) => { const zs = zoneOut(c.id); return { id: c.id, name: c.name, centroid: c.centroid, default_zoom: c.defaultZoom, is_active: c.isActive, country_code: ccOf(c.provinceId), zones: zs,
      rider_counts: zs.reduce((a, z) => ({ active: a.active + z.rider_counts.active, inactive: a.inactive + z.rider_counts.inactive }), { active: 0, inactive: 0 }) }; });
  const countryName = !cc || cc === HOME ? "Zambia" : (await db.doc(`countries/${cc}`).get()).get("name") ?? cc;
  return { country: { code: cc ?? HOME, name: countryName }, seeded: provinces.length > 0,
    provinces: [...provinces.map((p) => ({ id: p.id, name: p.name, centroid: p.centroid, is_active: p.isActive, cities: cityOut(p.id) })),
      ...(cityOut(null).length ? [{ id: "unassigned", name: "Other cities", centroid: null, is_active: false, cities: cityOut(null) }] : [])] };
});

export const admin_mapCity = onCall(async (req) => {
  const { scope } = await requireScopedAdmin(req, ...MAP_ROLES);
  const cityId = String(req.data?.cityId ?? "lusaka").slice(0, 60);
  const status = statusFilter(req.data?.status), zoneId = req.data?.zoneId ? String(req.data.zoneId) : null;
  const bbox = parseBbox(req.data?.bbox), limit = Math.min(2000, Math.max(1, Number(req.data?.limit) || 1000));
  const geo = await geoData();
  const { cities } = geo;
  const city = cities.find((c) => c.id === cityId);
  if (!city) throw new HttpsError("not-found", "City not found.");
  const access = cityAccess(scope, geo, cityId);
  if (access === "none") throw new HttpsError("permission-denied", "You don't have access to this city.");
  const zones = access === "full" ? geo.zones : geo.zones.filter((z) => scope!.includes(`zone:${z.id}`));
  let q = db.collection("riderLocations").where("cityId", "==", cityId);
  if (status === "active") q = q.where("status", "in", ["online", "on_delivery"]);
  if (status === "inactive") q = q.where("status", "==", "offline");
  q = q.orderBy("__name__").limit(limit);
  if (req.data?.after) q = q.startAfter(String(req.data.after));
  const snap = await q.get();
  const now = Date.now();
  let riders = snap.docs.map((d) => riderView(d.id, d.data(), now)).filter((r) => Number.isFinite(r.lat) && Number.isFinite(r.lng));
  if (zoneId) riders = riders.filter((r) => r.zone_id === zoneId);
  if (access === "partial") riders = riders.filter((r) => r.zone_id && zones.some((z) => z.id === r.zone_id));
  if (bbox) riders = riders.filter((r) => inBbox(r, bbox));
  const counts: Record<string, { active: number; on_delivery: number; inactive: number }> = {};
  for (const r of riders) { if (!r.zone_id) continue; const c = counts[r.zone_id] ??= { active: 0, on_delivery: 0, inactive: 0 };
    if (r.status === "online") c.active++; else if (r.status === "on_delivery") c.on_delivery++; else c.inactive++; }
  const cityZones = zones.filter((z) => z.cityId === cityId && (!zoneId || z.id === zoneId));
  return {
    city: { id: city.id, name: city.name, centroid: city.centroid, default_zoom: city.defaultZoom, radius_m: city.radiusM },
    zones: cityZones.map((z) => ({ id: z.id, name: z.name, type: z.type, centroid: z.centroid, radius_m: z.radiusM, is_active: z.isActive,
      boundary_geojson: z.boundary, boundary_source: z.boundarySource, rider_counts: counts[z.id] ?? { active: 0, on_delivery: 0, inactive: 0 } })),
    riders, next: snap.size === limit ? snap.docs[snap.size - 1].id : null, at: new Date(now).toISOString(),
  };
});

export const admin_mapCountry = onCall(async (req) => {
  const { scope } = await requireScopedAdmin(req, ...MAP_ROLES);
  const status = statusFilter(req.data?.status), zoom = Math.max(4, Math.min(20, Number(req.data?.zoom) || 6)), bbox = parseBbox(req.data?.bbox);
  const cityIds = Array.isArray(req.data?.cityIds) ? (req.data.cityIds as unknown[]).map(String).slice(0, 200) : null;
  const s = await snapshot();
  const keep = (st: RiderMapStatus) => status === "all" || (status === "active" ? isActiveStatus(st) : !isActiveStatus(st));
  // Area-limited admins: only cities fully in scope appear on the country view (zone-limited scopes use the city view).
  const geo = scope === null ? null : await geoData();
  const full = (cityId: string | null) => scope === null || (!!cityId && cityAccess(scope, geo!, cityId) === "full");
  let pts = s.points.filter((p) => keep(p.status) && full(p.cityId) && (!cityIds || (p.cityId && cityIds.includes(p.cityId))));
  if (bbox) pts = pts.filter((p) => inBbox(p, bbox));
  const cities = s.cities.filter((c) => full(c.id) && (!cityIds || cityIds.includes(c.id))).map((c) => ({ ...c, rider_counts: s.counts[c.id] ?? { active: 0, on_delivery: 0, inactive: 0 } }));
  // Individual riders only when zoomed in on an area; otherwise clusters keep the payload small.
  if (bbox && zoom >= 10) {
    const ids = pts.slice(0, 1000).map((p) => p.id);
    const docs = ids.length ? await db.getAll(...ids.map((id) => db.doc(`riderLocations/${id}`))) : [];
    return { mode: "riders", cities, riders: docs.filter((d) => d.exists).map((d) => riderView(d.id, d.data()!)), clusters: [], at: new Date(s.at * 1000).toISOString() };
  }
  return { mode: "clusters", cities, riders: [], clusters: clusterPoints(pts, zoom), at: new Date(s.at * 1000).toISOString() };
});

export const admin_riderTrail = onCall(async (req) => {
  const { scope } = await requireScopedAdmin(req, ...MAP_ROLES);
  const riderId = String(req.data?.riderId ?? ""); if (!riderId) throw new HttpsError("invalid-argument", "Rider required.");
  await assertRiderInScope(scope, riderId);
  const to = Date.parse(req.data?.to ?? "") || Date.now(), from = Date.parse(req.data?.from ?? "") || to - 8 * 3_600_000;
  if (to - from > 7 * 86_400_000) throw new HttpsError("invalid-argument", "Choose at most 7 days.");
  const snap = await db.collection("riderLocationHistory").where("riderId", "==", riderId)
    .where("recordedAt", ">=", Timestamp.fromMillis(from)).where("recordedAt", "<=", Timestamp.fromMillis(to)).orderBy("recordedAt").limit(3000).get();
  // Compact rows [lat, lng, unix seconds, status initial, zoneId] keep the trail small on a 3G link.
  return { rider_id: riderId, from: new Date(from).toISOString(), to: new Date(to).toISOString(),
    points: snap.docs.map((d) => { const x = d.data(); return [+x.lat.toFixed(5), +x.lng.toFixed(5), Math.round(x.recordedAt.toMillis() / 1000), String(x.status ?? "o")[0], x.zoneId ?? null]; }) };
});

/** Full phone number only on an explicit click, and every reveal is audit-logged. */
export const admin_revealRiderPhone = onCall(async (req) => {
  const a = await requireScopedAdmin(req, ...MAP_ROLES);
  const riderId = String(req.data?.riderId ?? "");
  await assertRiderInScope(a.scope, riderId);
  const u = (await db.doc(`users/${riderId}`).get()).data();
  if (!u || u.role !== "RIDER") throw new HttpsError("not-found", "Rider not found.");
  await audit(a, "rider.phone_reveal", `users/${riderId}`, null, { context: "live_map" }, ip(req));
  return { msisdn: u.msisdn ?? null };
});

export const admin_geoSeed = onCall({ timeoutSeconds: 120 }, async (req) => {
  const a = requireAdmin(req, "operations");
  const rep = await seedGeoHierarchy(db, a.uid);
  await bumpGeoVersion();
  await audit(a, "geo.seed", "geoMeta/state", null, { created: rep.zonesCreated.length, updated: rep.zonesUpdated.length, linked: rep.legacyLinked.length }, ip(req));
  return rep;
});

export const admin_geoImportBoundaries = onCall({ timeoutSeconds: 300, memory: "1GiB" }, async (req) => {
  const a = requireAdmin(req, "operations");
  let fc = req.data?.geojson;
  if (typeof fc === "string") { try { fc = JSON.parse(fc); } catch { throw new HttpsError("invalid-argument", "That file isn't valid GeoJSON."); } }
  const source = ["osm", "official", "manual"].includes(req.data?.source) ? req.data.source : "osm";
  const cityId = String(req.data?.cityId ?? "lusaka");
  const geo = await geoData();
  const city = geo.cities.find((c) => c.id === cityId);
  const cc = city ? geo.provinces.find((p) => p.id === city.provinceId)?.countryCode ?? HOME : HOME;
  const area = city && cc !== HOME ? { inArea: (p: { lat: number; lng: number }) => nearCity(p, city), areaName: `${city.name}'s area` } : {};
  const rep = await importBoundaries(db, fc, { cityId, source, dryRun: req.data?.dryRun === true, by: a.uid, ...area })
    .catch((e) => { throw new HttpsError("invalid-argument", String(e?.message ?? e)); });
  if (!rep.dryRun) { await bumpGeoVersion(); await audit(a, "geo.import_boundaries", "zones", null, { matched: rep.matched.length, source }, ip(req)); }
  return rep;
});

/** Create or edit a zone: unique (city, slug), centre picked automatically in its city (typed slips fixed), optional manual boundary polygon. */
export const admin_geoSaveZone = onCall(async (req) => {
  const a = requireAdmin(req, "operations");
  const d = req.data ?? {};
  const { cities, zones } = await geoData(true);
  const cityId = String(d.cityId ?? "");
  if (!cities.some((c) => c.id === cityId)) throw new HttpsError("invalid-argument", "Choose a city.");
  const name = String(d.name ?? "").trim().slice(0, 80);
  if (name.length < 2) throw new HttpsError("invalid-argument", "Enter the zone name.");
  const slug = slugify(d.slug || name);
  const type: ZoneType = ZONE_TYPES.includes(d.type) ? d.type : "suburb";
  const city = cities.find((c) => c.id === cityId)!;
  const cc = (await db.doc(`geoProvinces/${city.provinceId}`).get()).get("countryCode") ?? HOME;
  const home = cc === HOME;
  const here = (p: { lat: number; lng: number }) => home ? inZambia(p) : nearCity(p, city);
  const typed = d.lat !== undefined && d.lat !== null && d.lat !== "" && d.lng !== undefined && d.lng !== null && d.lng !== "";
  const before0 = d.id ? zones.find((z) => z.id === String(d.id)) : undefined;
  let lat: number, lng: number, placed: Placed;
  if (!typed && before0?.centroid && here(before0.centroid)) {
    // An edit without a centre keeps the zone's current one.
    ({ lat, lng } = before0.centroid); placed = "typed";
  } else {
    // Pick the centre automatically: fix typing slips, else known zone, Maps, or a point in the city's area — never a refusal.
    const countryName = home ? "Zambia" : (await db.doc(`countries/${cc}`).get()).get("name") ?? cc;
    const r = await autoCentre({ name, city, cc, countryName, typed: typed ? { lat: Number(d.lat), lng: Number(d.lng) } : null, ok: here });
    ({ lat, lng } = r.centroid); placed = r.placed;
  }
  const approximate = placed === "seed" || placed === "maps" || placed === "city_area";
  const note = placed === "corrected" ? "The centre you typed looked swapped or missing a minus sign, so it was corrected."
    : placed === "city_area" ? (typed ? `The centre you typed isn't in ${city.name}, so an approximate point in ${city.name} was used. Refine it later.` : `Approximate centre in ${city.name}. Refine it later.`)
    : null;
  const radiusM = Math.round(Number(d.radiusM) || defaultRadiusM(type));
  if (radiusM < 200 || radiusM > 20_000) throw new HttpsError("invalid-argument", "Radius must be between 200 m and 20 km.");
  const id = d.id ? String(d.id) : (zones.some((z) => z.id === slug) ? `${cityId}-${slug}` : slug);
  if (zones.some((z) => z.cityId === cityId && z.slug === slug && z.id !== id)) throw new HttpsError("already-exists", `${cityId} already has a zone called "${slug}".`);
  let boundary: Record<string, unknown> = {};
  if (d.boundaryGeojson === null) boundary = { boundaryGeojson: null, boundarySource: "centroid_radius" };
  else if (d.boundaryGeojson) {
    const v = validateGeometry(typeof d.boundaryGeojson === "string" ? JSON.parse(d.boundaryGeojson) : d.boundaryGeojson, here, home ? "Zambia" : `${city.name}'s area`);
    if (!v.ok) throw new HttpsError("invalid-argument", `Boundary rejected: ${v.reason}.`);
    boundary = { boundaryGeojson: JSON.stringify(v.geometry), boundarySource: "manual", areaM2: Math.round(v.areaM2) };
  }
  const centroid = { lat, lng };
  const before = zones.find((z) => z.id === id) ?? null;
  await db.doc(`zones/${id}`).set({ cityId, provinceId: city.provinceId, name, slug, type, centroid, centre: centroid, radiusM, radiusKm: radiusM / 1000, geohash: geohash(centroid, 7),
    isActive: d.isActive !== false, ...(before0 && !typed && placed === "typed" ? {} : { centreApproximate: approximate }),
    // Optional fields change only when sent, so a quick edit (or an activate/deactivate) keeps the rest.
    ...("deliveryFeeTier" in d ? { deliveryFeeTier: d.deliveryFeeTier ? String(d.deliveryFeeTier).slice(0, 4) : null } : {}),
    ...("etaMinutes" in d ? { etaMinutes: Number.isFinite(Number(d.etaMinutes)) && d.etaMinutes !== null && d.etaMinutes !== "" ? Number(d.etaMinutes) : null } : {}),
    ...("riderHubId" in d ? { riderHubId: d.riderHubId ? String(d.riderHubId) : null } : {}), city: city.name, province: city.provinceId,
    ...(before ? {} : { createdAt: FieldValue.serverTimestamp(), boundarySource: "centroid_radius", boundaryGeojson: null }), ...boundary,
    updatedAt: FieldValue.serverTimestamp(), updatedBy: a.uid }, { merge: true });
  await syncCityActive(cityId);
  await bumpGeoVersion();
  await audit(a, before ? "zone.update" : "zone.create", `zones/${id}`, before ? { name: before.name, radiusM: before.radiusM, isActive: before.isActive } : null, { name, radiusM, isActive: d.isActive !== false }, ip(req));
  return { id, centroid, found: placed === "maps" || placed === "seed", placed, approximate, note };
});

/** Every minute: riders silent for 120 s turn grey on the map; the Country summary channel is refreshed. */
export const scheduled_riderLocationSweep = onSchedule({ schedule: "every 1 minutes", timeoutSeconds: 120 }, async () => { await sweepRiderLocations(); });
