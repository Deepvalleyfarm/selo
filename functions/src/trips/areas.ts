/**
 * Where passenger rides are on: area resolution and demand signals.
 *
 * Admins switch rides on or off per country, province, city or zone (territory) in config/trips.areas; the most specific
 * explicit switch wins (trips/model.ts rideAreaOn). A user sees "Book a Ride" only when the place they registered is on.
 * When they are somewhere rides are off, the app says so and offers "Tell us you want rides here": that records one
 * demand signal per user per area (rideDemand/{areaKey}__{uid}) and keeps a per-area tally (rideDemandAreas/{areaKey})
 * for the back office demand report.
 */
import { FieldValue } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { onCall } from "../activity";
import { SMS_SECRETS, db } from "../config";
import { requireAdmin, requireUser } from "../util";
import { rideAreaOn, type TripsConfig } from "./model";

export interface Area { chain: string[]; cityId: string | null; zoneId: string | null; countryCode: string; label: string; key: string }

const ll = (v: any): { lat: number; lng: number } | null =>
  v && Number.isFinite(Number(v.lat ?? v.latitude)) && Number.isFinite(Number(v.lng ?? v.longitude)) && Math.abs(Number(v.lat ?? v.latitude)) <= 90
    ? { lat: Number(v.lat ?? v.latitude), lng: Number(v.lng ?? v.longitude) } : null;

/** Area chain (most specific first: zone, city, province, country) and a readable name for a point. */
export async function areaAt(at: { lat: number; lng: number } | null, cc: string): Promise<Area> {
  const country: Area = { chain: [`country:${cc}`], cityId: null, zoneId: null, countryCode: cc, label: cc, key: `country:${cc}` };
  if (!at) return country;
  try {
    const { geoData } = await import("../geozones/store");
    const geo = await geoData();
    if (cc !== "ZM") {
      const hit = await (await import("../country/local")).serviceCityAt(at, cc);
      return hit ? { chain: [`city:${hit.city.id}`, `country:${cc}`], cityId: hit.city.id, zoneId: null, countryCode: cc, label: hit.city.name, key: `city:${hit.city.id}` } : country;
    }
    const { resolveZone } = await import("../geozones/core");
    const { areaChain } = await import("../franchise/scope");
    const z = resolveZone(geo.index, at.lat, at.lng) as any;
    const chain = areaChain(geo as any, { zoneId: z?.zoneId ?? null, cityId: z?.cityId ?? null, countryCode: cc });
    if (!chain.length) return country;
    const zone = z?.zoneId ? geo.zones.find((x) => x.id === z.zoneId) : null, city = z?.cityId ? geo.cities.find((x) => x.id === z.cityId) : null;
    const label = [zone?.name, city?.name].filter(Boolean).join(", ") || cc;
    return { chain, cityId: z?.cityId ?? null, zoneId: z?.zoneId ?? null, countryCode: cc, label, key: chain[0] };
  } catch { return country; }
}

/** The area a user registered in (their saved registration location; country only when none). */
export async function registeredArea(u: Record<string, any>): Promise<Area> {
  return areaAt(ll(u.geo) ?? ll(u.location), String(u.countryCode ?? "ZM"));
}

/** Rides for this user: visible (registered area on) and, when a point is given, available there. */
export async function rideAccess(c: TripsConfig, u: Record<string, any>, at?: { lat: number; lng: number } | null) {
  const home = await registeredArea(u);
  const visible = rideAreaOn(c, home.chain);
  const here = at ? await areaAt(at, String(u.countryCode ?? "ZM")) : null;
  return { visible, home, here, hereOn: here ? rideAreaOn(c, here.chain) : visible };
}

/** Readable name of an area key for the demand report. */
async function labelOf(key: string) {
  const [kind, id] = key.split(":");
  if (kind === "country") return id;
  const { geoData } = await import("../geozones/store");
  const g = await geoData().catch(() => null);
  const hit = kind === "zone" ? g?.zones.find((x) => x.id === id) : kind === "city" ? g?.cities.find((x) => x.id === id) : g?.provinces.find((x) => x.id === id);
  return hit?.name ?? id;
}

/* ------------------------------------------------------------------ callables */

/** Can I book a ride here? { visible, hereOn, area: { key, label }, asked } — the app shows the unavailable state when hereOn is false. */
export const ride_availability = onCall({ secrets: [...SMS_SECRETS] }, async (req) => {
  const { uid } = requireUser(req);
  const { loadTrips } = await import("./index");
  const c = await loadTrips();
  const u = (await db.doc(`users/${uid}`).get()).data() ?? {};
  const at = ll(req.data);
  const a = await rideAccess(c, u, at);
  const area = a.here ?? a.home;
  const key = area.key;
  const asked = (await db.doc(`rideDemand/${demandId(key, uid)}`).get()).exists;
  // Carpooling is offered only where a Super Admin switched it on for the country (and rides are on here).
  const { loadMobility } = await import("../mobility");
  const carpool = a.hereOn && (await loadMobility()).carpool[String(area.countryCode ?? u.countryCode ?? "ZM")] === true;
  return { visible: a.visible, hereOn: a.hereOn, area: { key, label: area.label, countryCode: area.countryCode }, asked, carpool,
    message: a.hereOn ? null : `Book a Ride isn't available in ${area.label} yet, so you can't book a ride here. Tell us you want it and we'll count your request.` };
});

const demandId = (key: string, uid: string) => `${key.replace(/[^A-Za-z0-9_.:-]/g, "_").replace(/:/g, "_")}__${uid}`;
/** One signal per user per area; asking again within a day only refreshes the time. Returns the area's totals. */
export async function recordDemand(uid: string, u: Record<string, any>, area: Area, source: string) {
  const key = area.key;
  const ref = db.doc(`rideDemand/${demandId(key, uid)}`), agg = db.doc(`rideDemandAreas/${key.replace(/[/]/g, "_")}`);
  return db.runTransaction(async (tx) => {
    const [mine, tot] = await Promise.all([tx.get(ref), tx.get(agg)]);
    const last = mine.get("lastAt")?.toMillis?.() ?? 0;
    const repeat = mine.exists && Date.now() - last < 86_400_000;
    const base = { areaKey: key, label: area.label, countryCode: area.countryCode, cityId: area.cityId, zoneId: area.zoneId, chain: area.chain };
    tx.set(ref, { ...base, uid, role: u.role ?? null, source, count: FieldValue.increment(repeat ? 0 : 1), lastAt: FieldValue.serverTimestamp(),
      ...(mine.exists ? {} : { firstAt: FieldValue.serverTimestamp() }) }, { merge: true });
    if (!repeat) tx.set(agg, { ...base, requests: FieldValue.increment(1), uniqueUsers: FieldValue.increment(mine.exists ? 0 : 1),
      [`byRole.${String(u.role ?? "UNKNOWN")}`]: FieldValue.increment(mine.exists ? 0 : 1), lastAt: FieldValue.serverTimestamp() }, { merge: true });
    return { uniqueUsers: Number(tot.get("uniqueUsers") ?? 0) + (mine.exists ? 0 : 1), repeat };
  });
}

/** "Tell us you want rides here" — from the unavailable screen. Location optional (else the registered area). */
export const ride_demand = onCall({ secrets: [...SMS_SECRETS] }, async (req) => {
  const { uid } = requireUser(req);
  const { loadTrips } = await import("./index");
  const c = await loadTrips();
  const u = (await db.doc(`users/${uid}`).get()).data() ?? {};
  const at = ll(req.data);
  const area = at ? await areaAt(at, String(u.countryCode ?? "ZM")) : await registeredArea(u);
  if (rideAreaOn(c, area.chain)) return { ok: true, alreadyOn: true, area: { key: area.key, label: area.label } };
  const r = await recordDemand(uid, u, area, String(req.data?.source ?? "app").slice(0, 20));
  return { ok: true, alreadyOn: false, repeat: r.repeat, area: { key: area.key, label: area.label },
    message: r.repeat ? `We already have your request for ${area.label}. Thank you.` : `Thanks. We've noted that you want rides in ${area.label}.` };
});

/** Back office demand report: areas by unique users, with whether rides are on there now. Scoped admins see their areas. */
export const admin_ride_demand = onCall(async (req) => {
  const { requireScopedAdmin, inScope } = await import("../franchise/scope");
  const a = await requireScopedAdmin(req, "operations", "finance", "support", "dispatcher");
  const { loadTrips } = await import("./index");
  const c = await loadTrips(true);
  const snap = await db.collection("rideDemandAreas").orderBy("uniqueUsers", "desc").limit(300).get();
  const rows = await Promise.all(snap.docs.filter((d) => inScope(a.scope as any, (d.get("chain") ?? [`country:${d.get("countryCode") ?? "ZM"}`]) as any)).map(async (d) => ({
    areaKey: d.get("areaKey"), label: d.get("label") ?? (await labelOf(d.get("areaKey"))), countryCode: d.get("countryCode"), cityId: d.get("cityId") ?? null,
    zoneId: d.get("zoneId") ?? null, uniqueUsers: d.get("uniqueUsers") ?? 0, requests: d.get("requests") ?? 0, byRole: d.get("byRole") ?? {},
    lastAtMs: d.get("lastAt")?.toMillis?.() ?? null, onNow: rideAreaOn(c, d.get("chain") ?? []) })));
  return { rows, totalUsers: rows.reduce((s, r) => s + r.uniqueUsers, 0) };
});

/** Area names for the back office switch editor (provinces, cities, zones of the hierarchy). */
export const admin_ride_areas = onCall(async (req) => {
  requireAdmin(req, "operations", "finance");
  const { geoData } = await import("../geozones/store");
  const g = await geoData();
  if (!g) throw new HttpsError("unavailable", "Area hierarchy isn't loaded.");
  return { provinces: g.provinces.filter((p) => p.isActive).map((p) => ({ key: `province:${p.id}`, name: p.name, countryCode: p.countryCode })),
    cities: g.cities.filter((x) => x.isActive).map((x) => ({ key: `city:${x.id}`, name: x.name, parent: `province:${x.provinceId}` })),
    zones: g.zones.filter((z) => z.isActive).map((z) => ({ key: `zone:${z.id}`, name: z.name, parent: `city:${z.cityId}` })) };
});
