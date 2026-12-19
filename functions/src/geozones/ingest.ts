/**
 * Rider location ingestion for the live map (called from rider_ping, so the installed app needs no change).
 *
 * riderLocations/{uid}: one doc per rider, latest accepted position. Legacy fields (lat, lng, accuracy, at) stay for the
 *   delivery geofence, tracking and SOS. New: accuracyM, heading, speed, zoneId, cityId, status, lastSeenAt,
 *   lastOnlineAt/Lat/Lng/ZoneId/CityId, geohash, card (name, masked phone, vehicle — so the map needs no user lookups).
 * riderLocationHistory/{auto}: sampled trail, deleted after 30 days by a Firestore TTL policy on expireAt.
 * RTDB map/city/{cityId}/{uid}: compact live entries the back office listens to (the realtime channel; bandwidth-billed,
 *   so a busy map doesn't multiply Firestore reads). map/country: per-city counts + clusters, refreshed every minute.
 *
 * Privacy: positions are stored only while a rider is online or on a delivery. Pings from an off-duty rider are ignored,
 * and going offline never deletes the last known position.
 */
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { db } from "../config";
import { maskMsisdn } from "../domain";
import { acceptPing, clusterPoints, geohash, PING_RULES, type MapPoint, type RiderMapStatus } from "./core";
import { geoData, resolveZoneAt } from "./store";

const HISTORY_ONLINE_EVERY_MS = 120_000; // on a delivery every accepted ping is kept
const HISTORY_TTL_DAYS = 30;
export const OUTSIDE = "outside"; // RTDB bucket for riders outside every city

let rtdbOff = process.env.SELO_RTDB_OFF === "1";
/** Live channel write; never holds up or fails a ping. */
export async function live(path: string, value: unknown) {
  if (rtdbOff) return;
  try {
    const { getDatabase } = await import("firebase-admin/database");
    const ref = getDatabase().ref(path);
    await Promise.race([value === null ? ref.remove() : ref.set(value), new Promise((r) => setTimeout(r, 1_500))]);
  } catch (e) { if (/database url|databaseurl/i.test(String(e))) rtdbOff = true; }
}
const entry = (d: { lat: number; lng: number; status: RiderMapStatus; zoneId: string | null; atMs: number }) =>
  ({ la: +d.lat.toFixed(5), ln: +d.lng.toFixed(5), s: d.status === "on_delivery" ? "d" : d.status === "online" ? "o" : "x", z: d.zoneId ?? null, t: Math.round(d.atMs / 1000) });

export interface PingIn { lat: number; lng: number; accuracyM: number | null; heading: number | null; speed: number | null }
export type PingOut = { accepted: true; status: RiderMapStatus; zoneId: string | null; cityId: string | null } | { accepted: false; reason: "low_accuracy" | "throttled" | "off_duty" };

async function riderCard(uid: string) {
  const u = (await db.doc(`users/${uid}`).get()).data() ?? {};
  return { name: String(u.fullName ?? u.name ?? "Rider").slice(0, 60), phoneMasked: u.msisdn ? maskMsisdn(String(u.msisdn)) : null,
    vehicle: u.vehicle ?? u.vehicleDetails?.type ?? null, plate: u.vehicleDetails?.plate ?? null };
}

export async function ingestPing(uid: string, p: PingIn, status: RiderMapStatus, nowMs = Date.now()): Promise<PingOut> {
  if (p.accuracyM != null && p.accuracyM > PING_RULES.maxAccuracyM) return { accepted: false, reason: "low_accuracy" };
  if (status === "offline") return { accepted: false, reason: "off_duty" };
  const ref = db.doc(`riderLocations/${uid}`);
  const prev = (await ref.get()).data() ?? {};
  if (!acceptPing(typeof prev.lastAcceptedAt === "number" ? prev.lastAcceptedAt : null, nowMs, status)) return { accepted: false, reason: "throttled" };
  const r = await resolveZoneAt(p.lat, p.lng);
  const zoneId = r?.zoneId ?? null, cityId = r?.cityId ?? null;
  const now = Timestamp.fromMillis(nowMs);
  const card = !prev.card || (prev.cardAt ?? 0) < nowMs - 86_400_000 ? await riderCard(uid) : null;
  const keepHistory = status === "on_delivery" || nowMs - (prev.lastHistoryAt ?? 0) >= HISTORY_ONLINE_EVERY_MS;
  await ref.set({
    riderId: uid, lat: p.lat, lng: p.lng, accuracy: p.accuracyM, at: now, // legacy fields (geofence, tracking, SOS)
    accuracyM: p.accuracyM, heading: p.heading, speed: p.speed, zoneId, cityId, status, geohash: geohash(p, 9),
    lastSeenAt: now, lastAcceptedAt: nowMs,
    lastOnlineAt: now, lastOnlineLat: p.lat, lastOnlineLng: p.lng, lastOnlineZoneId: zoneId, lastOnlineCityId: cityId,
    offlineAt: null, offlineReason: null,
    ...(card ? { card, cardAt: nowMs } : {}), ...(keepHistory ? { lastHistoryAt: nowMs } : {}),
  }, { merge: true });
  if (keepHistory) await db.collection("riderLocationHistory").add({ riderId: uid, lat: p.lat, lng: p.lng, zoneId, cityId, status, recordedAt: now,
    expireAt: Timestamp.fromMillis(nowMs + HISTORY_TTL_DAYS * 86_400_000) });
  const bucket = cityId ?? OUTSIDE, prevBucket = prev.cityId === undefined ? undefined : (prev.cityId ?? OUTSIDE);
  if (prevBucket !== undefined && prevBucket !== bucket) await live(`map/city/${prevBucket}/${uid}`, null);
  await live(`map/city/${bucket}/${uid}`, entry({ lat: p.lat, lng: p.lng, status, zoneId, atMs: nowMs }));
  return { accepted: true, status, zoneId, cityId };
}

/**
 * Explicit offline (toggle, logout, suspension, auto-offline) or no ping for 120 s. Only the status changes: the last
 * position and last_online_* stay exactly as the final online ping left them.
 */
export async function markRiderOffline(uid: string, reason: string, nowMs = Date.now()) {
  const ref = db.doc(`riderLocations/${uid}`);
  const d = (await ref.get()).data();
  if (!d || d.status === "offline") return false;
  await ref.set({ status: "offline", offlineAt: Timestamp.fromMillis(nowMs), offlineReason: reason }, { merge: true });
  if (Number.isFinite(d.lastOnlineLat)) await live(`map/city/${d.lastOnlineCityId ?? d.cityId ?? OUTSIDE}/${uid}`,
    entry({ lat: d.lastOnlineLat, lng: d.lastOnlineLng, status: "offline", zoneId: d.lastOnlineZoneId ?? null, atMs: (d.lastOnlineAt as Timestamp)?.toMillis?.() ?? nowMs }));
  return true;
}

/** Every minute: riders silent for 120 s go offline on the map; the country summary channel is refreshed. */
export async function sweepRiderLocations(nowMs = Date.now()) {
  const cutoff = Timestamp.fromMillis(nowMs - PING_RULES.offlineAfterSec * 1000);
  const silent = await db.collection("riderLocations").where("status", "in", ["online", "on_delivery"]).where("lastSeenAt", "<", cutoff).limit(500).get();
  let offline = 0;
  // Riders who went online stay online on the map (at their last position) until they tap Go offline.
  const pres = silent.empty ? [] : await db.getAll(...silent.docs.map((d) => db.doc(`riderPresence/${d.id}`)));
  for (const [i, d] of silent.docs.entries()) {
    if (pres[i]?.get("isOnline") === true || Number(pres[i]?.get("activeCount") ?? 0) > 0) continue;
    if (await markRiderOffline(d.id, "no_ping", nowMs)) offline++;
  }
  await publishCountrySummary(nowMs).catch(() => undefined);
  return { offline };
}

/** One small document for the Country view: counts per city and clusters at a few zoom levels. */
export async function countrySnapshot(nowMs = Date.now()) {
  const all = await db.collection("riderLocations").select("lat", "lng", "status", "cityId", "lastOnlineLat", "lastOnlineLng", "lastOnlineCityId").limit(10_000).get();
  const points: (MapPoint & { cityId: string | null })[] = [];
  for (const d of all.docs) {
    const x = d.data(); const off = x.status === "offline";
    const lat = off ? x.lastOnlineLat ?? x.lat : x.lat, lng = off ? x.lastOnlineLng ?? x.lng : x.lng;
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    points.push({ id: d.id, lat, lng, status: (x.status ?? "offline") as RiderMapStatus, cityId: (off ? x.lastOnlineCityId : x.cityId) ?? null });
  }
  const { cities } = await geoData();
  const counts: Record<string, { active: number; on_delivery: number; inactive: number }> = {};
  for (const p of points) {
    const k = p.cityId ?? OUTSIDE; const c = counts[k] ??= { active: 0, on_delivery: 0, inactive: 0 };
    if (p.status === "online") c.active++; else if (p.status === "on_delivery") c.on_delivery++; else c.inactive++;
  }
  const clusters: Record<string, ReturnType<typeof clusterPoints>> = {};
  for (const z of [5, 6, 7, 8, 9]) clusters[`z${z}`] = clusterPoints(points, z);
  return { at: Math.round(nowMs / 1000), points, counts, clusters, cities: cities.map((c) => ({ id: c.id, name: c.name, centroid: c.centroid, isActive: c.isActive, defaultZoom: c.defaultZoom })) };
}
async function publishCountrySummary(nowMs: number) {
  const s = await countrySnapshot(nowMs);
  await live("map/country", { at: s.at, counts: s.counts, clusters: s.clusters });
}

export const _historyEveryMs = HISTORY_ONLINE_EVERY_MS;
export { FieldValue };
