/**
 * SeloNav storage, learning and routing (rules in selonav-core.ts).
 *  - navTiles/{geohash5}: learned road graph tiles (aggregate counts only, no rider identity)
 *  - addresses: collection and delivery points confirmed by the rider's GPS are added to the shared address store
 *    (source "collected"/"delivered", verified counts), so search, pin drop and pricing use real doors
 *  - routing: learned route first when it is confident; Google only when SeloNav doesn't know the way yet
 */
import { FieldValue, type DocumentData } from "firebase-admin/firestore";
import { onDocumentUpdated } from "firebase-functions/v2/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { logger } from "firebase-functions/v2";
import { onCall } from "../activity";
import { DB_ID, db } from "../config";
import { encodePolyline, haversineM, isLL, toLL } from "../maps/geo-math";
import { requireAdmin } from "../util";
import { buildGraph, cleanTrail, learnedRoute, tilesFor, tileUpdates, trailToGraph, type Fix, type LL, type Tile } from "./selonav-core";

const tileRef = (k: string) => db.doc(`navTiles/${k}`);

/** Add a rider's job trail to the road graph (called from rider_ping while the rider is on a job). */
export async function ingestTrail(fixes: Fix[]) {
  const trail = cleanTrail(fixes);
  if (trail.length < 2) return 0;
  const { edges, nodes } = trailToGraph(trail);
  if (!edges.length) return 0;
  const inc = FieldValue.increment;
  const b = db.batch();
  for (const [k, t] of tileUpdates(edges, nodes)) {
    const n: Record<string, unknown> = {}, e: Record<string, unknown> = {};
    for (const [cell, x] of Object.entries(t.n ?? {})) n[cell] = { c: inc(x.c), la: inc(x.la), lo: inc(x.lo) };
    for (const [key, x] of Object.entries(t.e ?? {})) e[key] = { c: inc(x.c), m: inc(Math.round(x.m)), s: inc(Math.round(x.s)) };
    b.set(tileRef(k), { n, e, obs: inc(Object.keys(e).length), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  }
  await b.commit();
  cache.clear(); // newly learned streets are usable straight away on this instance
  return edges.length;
}

/* ---------------------------------------------------------------- routing */

const cache = new Map<string, { at: number; t: Tile }>();
async function loadTiles(keys: string[]): Promise<Tile[]> {
  const now = Date.now(), missing = keys.filter((k) => !cache.has(k) || now - cache.get(k)!.at > 10 * 60_000);
  if (missing.length) {
    const snaps = await db.getAll(...missing.map(tileRef));
    snaps.forEach((s, i) => cache.set(missing[i], { at: now, t: (s.data() as Tile | undefined) ?? {} }));
  }
  return keys.map((k) => cache.get(k)!.t);
}

/** Route from what riders have driven. Null when SeloNav doesn't know the way well enough yet. */
export async function learnedRouteBetween(from: LL, to: LL, minConfidence = 0.5) {
  try {
    const g = buildGraph(await loadTiles(tilesFor(from, to)));
    if (!g.adj.size) return null;
    const r = learnedRoute(g, from, to);
    return r && r.confidence >= minConfidence ? r : null;
  } catch (e) { logger.warn("selonav route", String(e)); return null; }
}

/* ---------------------------------------------------------------- places */

/** A collection or delivery point confirmed by where the rider actually stood. */
export async function learnPlace(at: LL, kind: "collected" | "delivered", label: string, address: string) {
  const cell = `${at.lat.toFixed(3)},${at.lng.toFixed(3)}`;
  const near = await db.collection("addresses").where("cell", "==", cell).limit(50).get();
  const best = near.docs.map((d) => ({ d, m: haversineM(at, { lat: d.get("lat"), lng: d.get("lng") }) })).sort((a, b) => a.m - b.m)[0];
  if (best && best.m <= 30) {
    await best.d.ref.update({ [`verified.${kind}`]: FieldValue.increment(1), "verified.lastAt": FieldValue.serverTimestamp(),
      "verified.sumLat": FieldValue.increment(at.lat), "verified.sumLng": FieldValue.increment(at.lng), "verified.n": FieldValue.increment(1), useCount: FieldValue.increment(1) });
    return best.d.id;
  }
  const { saveAddress } = await import("../geo");
  const r = await saveAddress("selonav", { label: label || (kind === "delivered" ? "Delivery point" : "Collection point"), address: address || label, lat: at.lat, lng: at.lng, source: kind });
  await db.doc(`addresses/${r.id}`).set({ verified: { [kind]: 1, n: 1, sumLat: at.lat, sumLng: at.lng, lastAt: FieldValue.serverTimestamp() } }, { merge: true });
  return r.id;
}

/** Where the rider was at the moment of a pickup or delivery (the last ping, if fresh). */
function riderSpot(d: DocumentData): LL | null {
  const g = d.riderGeo as { lat: number; lng: number; at?: { toMillis?: () => number } } | undefined;
  if (!g || !isLL(g)) return null;
  const at = g.at?.toMillis?.() ?? 0;
  return Date.now() - at <= 5 * 60_000 ? toLL(g) : null;
}

/** Parcels: picked up → learn the collection point; delivered → learn the door. */
export const onParcelNavLearn = onDocumentUpdated({ document: "parcels/{id}", database: DB_ID }, async (e) => {
  const b = e.data?.before?.data?.(), a = e.data?.after?.data?.();
  if (!a || !b || a.status === b.status || a.env === "sandbox") return;
  const spot = riderSpot(a); if (!spot) return;
  if (a.status === "IN_TRANSIT" && b.status === "RIDER_ASSIGNED" && haversineM(spot, a.pickup) <= 250)
    await learnPlace(spot, "collected", a.pickup?.label ?? "", a.pickup?.address ?? "").catch(() => undefined);
  if (["DELIVERED", "COMPLETED"].includes(a.status) && b.status !== "DELIVERED" && a.dropoff && haversineM(spot, a.dropoff) <= 250)
    await learnPlace(spot, "delivered", a.dropoff?.label ?? "", a.dropoff?.address ?? "").catch(() => undefined);
});
/** Marketplace orders: the same for seller collection points and buyer doors. */
export const onOrderNavLearn = onDocumentUpdated({ document: "orders/{id}", database: DB_ID }, async (e) => {
  const b = e.data?.before?.data?.(), a = e.data?.after?.data?.();
  if (!a || !b || a.state === b.state) return;
  const spot = riderSpot(a); if (!spot) return;
  if (a.state === "PICKED_UP" && isLL(a.pickupGeo) && haversineM(spot, a.pickupGeo) <= 250)
    await learnPlace(spot, "collected", a.sellerName ?? a.pickup ?? "", String(a.pickup ?? "")).catch(() => undefined);
  if (["DELIVERED", "COMPLETED"].includes(a.state) && b.state !== "DELIVERED" && isLL(a.dropoffGeo) && haversineM(spot, a.dropoffGeo) <= 250)
    await learnPlace(spot, "delivered", String(a.dropoff ?? "").split(",")[0], String(a.dropoff ?? "")).catch(() => undefined);
});

/* ---------------------------------------------------------------- callables */

/** Learned route for the app (rider navigation fallback, previews). */
export const nav_route = onCall(async (req) => {
  if (!req.auth) throw new HttpsError("unauthenticated", "Please log in again.");
  if (!isLL(req.data?.from) || !isLL(req.data?.to)) throw new HttpsError("invalid-argument", "Both points are required.");
  const r = await learnedRouteBetween(toLL(req.data.from), toLL(req.data.to), 0);
  if (!r) return { known: false };
  return { known: true, distanceM: r.distanceM, durationS: r.durationS, polyline: encodePolyline(r.path), confidence: Math.round(r.confidence * 100) / 100, source: "selonav" };
});

/** How much SeloNav has learned (back office). */
export const admin_navStats = onCall(async (req) => {
  requireAdmin(req, "operations", "analyst");
  const [tiles, collected, delivered] = await Promise.all([db.collection("navTiles").select("obs", "updatedAt").get(),
    db.collection("addresses").where("source", "==", "collected").count().get(), db.collection("addresses").where("source", "==", "delivered").count().get()]);
  const verified = await db.collection("addresses").where("verified.n", ">", 0).count().get().catch(() => null);
  return { tiles: tiles.size, observations: tiles.docs.reduce((s, d) => s + (d.get("obs") ?? 0), 0),
    placesLearned: collected.data().count + delivered.data().count, placesVerified: verified?.data().count ?? null,
    lastLearnedAt: tiles.docs.reduce((m, d) => Math.max(m, d.get("updatedAt")?.toMillis?.() ?? 0), 0) || null };
});
