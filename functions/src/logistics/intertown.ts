/**
 * Inter-town logistics (Logistics Phase 6) — hubs, line-haul routes, transport operators, manifests, hub scanning and
 * the inter-town leg of the existing parcel lifecycle. Rules live in intertown-rules.ts.
 *
 * Configuration only until SeloNaChipa names its first transport operator: the whole service is off
 * (logisticsConfig/intertown.enabled = false) and every route starts as a draft, so nothing can be booked until an
 * admin activates an operator, both hubs and a route, and switches the service on.
 *
 * Money: the customer pays once (first mile + line-haul + last mile + service fee + insurance), held in escrow per leg.
 *   origin hub receipt scan → first-mile rider earnings, platform fee and Social Fund released
 *   manifest closed with the parcel received → line-haul released (operator payout + SeloNaChipa margin)
 *   delivery code (door) or hub collection code → last-mile rider, service fee and insurance released
 */
import { smsName } from "../smsala/text";
import { createHash } from "node:crypto";
import { FieldValue, Timestamp, type Transaction } from "firebase-admin/firestore";
import { HttpsError, type CallableRequest } from "firebase-functions/v2/https";
import { onCall } from "../activity";
import { LIPILA_API_KEY, MAPS_API_KEY, SMS_SECRETS, db, loadConfig } from "../config";
import { normaliseMsisdn } from "../domain";
import { releaseGuard, writeLedger } from "../ledger";
import { canMoveParcel, cityOf, generateDeliveryCode, generatePickupPin, type ParcelStatus } from "../parcel-rules";
import { audit, notify, requireAdmin, str } from "../util";
import { canMoveManifest, cleanRoute, combineQuote, linehaulPrice, loadProblem, reconcile, routeProblem, scanMeaning, type Hub, type IntertownMode, type LinehaulRoute } from "./intertown-rules";

const SECRETS = [...SMS_SECRETS, LIPILA_API_KEY, MAPS_API_KEY];
const ms = (t: any): number | null => (t?.toMillis ? t.toMillis() : null);
const cfgRef = () => db.doc("logisticsConfig/intertown");
const parcelRef = (id: string) => db.doc(`parcels/${id}`);
const hash = (s: string) => createHash("sha256").update(s).digest("hex");

export async function intertownEnabled() { return (await cfgRef().get()).get("enabled") === true; }

async function loadRoute(routeId: string) {
  const r = (await db.doc(`linehaulRoutes/${routeId}`).get()).data() as LinehaulRoute | undefined;
  if (!r) return { r: null, origin: null, dest: null, op: null };
  const [o, d, op] = await Promise.all([db.doc(`hubs/${r.originHubId}`).get(), db.doc(`hubs/${r.destHubId}`).get(), db.doc(`transportOperators/${r.operatorId}`).get()]);
  return { r, origin: (o.data() as Hub | undefined) ?? null, dest: (d.data() as Hub | undefined) ?? null, op: op.data() ?? null };
}
const hubStop = (h: Hub & { address?: string }) => ({ lat: h.lat, lng: h.lng, label: h.name, address: h.address ?? h.name });

/**
 * Full inter-town quote (also used by createParcelFor at booking, so the price booked is the price quoted).
 * The pickup must be in the origin hub's city and, for door delivery, the drop-off in the destination hub's city.
 */
export async function intertownQuote(pickupIn: any, dropoffIn: any, weightBand: string, routeId: string, mode: IntertownMode, declaredNgwee = 0, cfgIn?: any) {
  const { r, origin, dest, op } = await loadRoute(String(routeId ?? ""));
  const problem = routeProblem(r, await intertownEnabled(), origin, dest, op as any);
  if (problem) throw new HttpsError("failed-precondition", problem);
  const P = await import("../parcels");
  const cfg = cfgIn ?? await loadConfig();
  const pickup = P.parcelStop(pickupIn, "pickup");
  if (cityOf(pickup)?.id !== origin!.cityId) throw new HttpsError("invalid-argument", `Collection must be in ${cityOf(origin!)?.name ?? "the origin hub's city"} for this route.`);
  const originStop = P.parcelStop(hubStop(origin!), "origin hub"), destStop = P.parcelStop(hubStop(dest!), "destination hub");
  const first = await P.parcelQuote(pickup, originStop, declaredNgwee, cfg, weightBand);
  let last = null, finalDropoff = destStop;
  if (mode === "door") {
    const drop = P.parcelStop(dropoffIn, "delivery address");
    if (cityOf(drop)?.id !== dest!.cityId) throw new HttpsError("invalid-argument", `Delivery must be in ${cityOf(dest!)?.name ?? "the destination hub's city"} for this route.`);
    last = await P.parcelQuote(destStop, drop, 0, cfg, weightBand);
    finalDropoff = drop;
  }
  const line = linehaulPrice(r!, weightBand);
  const total = combineQuote(first, line, last, r!.transitHours);
  return { ...total, ...line, first, last, originStop, destStop, finalDropoff, approximate: first.approximate || !!last?.approximate,
    route: { routeId, originHubId: r!.originHubId, destHubId: r!.destHubId, originHubName: origin!.name, destHubName: dest!.name, operatorId: r!.operatorId, transitHours: r!.transitHours },
    originCity: cityOf(origin!)?.name ?? origin!.cityId, destCity: cityOf(dest!)?.name ?? dest!.cityId };
}

/** Escrow HELD legs that an inter-town parcel adds on payment (line-haul and the last-mile delivery fee). */
export function holdIntertownLegs(tx: Transaction, id: string, fees: any, ref: string) {
  const it = fees?.intertown;
  if (!it) return;
  if (it.linehaulNgwee > 0) writeLedger(tx, { kind: "parcel", orderId: id, type: "HELD", leg: "linehaul_fee", party: "escrow", amountNgwee: it.linehaulNgwee, ref });
  if (it.lastMile?.deliveryNgwee > 0) writeLedger(tx, { kind: "parcel", orderId: id, type: "HELD", leg: "delivery_fee", party: "escrow", amountNgwee: it.lastMile.deliveryNgwee, ref, note: "last mile" });
}

/* ================================================================ public */

/** Inter-town routes customers can book now (empty while the service is off). */
export const intertown_routes = onCall(async (req) => {
  if (!req.auth) throw new HttpsError("unauthenticated", "Sign in first.");
  if (!(await intertownEnabled())) return { enabled: false, routes: [] };
  // Inter-town hubs and routes are in Zambia: users of other countries see none (booking is refused for them too).
  if (String((await db.doc(`users/${req.auth.uid}`).get()).get("countryCode") ?? "ZM") !== "ZM") return { enabled: false, routes: [] };
  const rs = await db.collection("linehaulRoutes").where("status", "==", "active").limit(200).get();
  const hubs = new Map((await db.collection("hubs").where("status", "==", "active").get()).docs.map((d) => [d.id, d.data() as Hub & { address?: string }]));
  return { enabled: true, routes: rs.docs.filter((d) => hubs.has(d.get("originHubId")) && hubs.has(d.get("destHubId"))).map((d) => {
    const o = hubs.get(d.get("originHubId"))!, t = hubs.get(d.get("destHubId"))!;
    return { routeId: d.id, from: { hubId: d.get("originHubId"), name: o.name, cityId: o.cityId, city: cityOf(o)?.name ?? o.cityId, address: o.address ?? null },
      to: { hubId: d.get("destHubId"), name: t.name, cityId: t.cityId, city: cityOf(t)?.name ?? t.cityId, address: t.address ?? null }, transitHours: d.get("transitHours"), schedule: d.get("schedule") ?? "" };
  }) };
});

export const intertown_quote = onCall({ secrets: SECRETS }, async (req) => {
  if (!req.auth) throw new HttpsError("unauthenticated", "Sign in first.");
  const d = req.data ?? {};
  const q = await intertownQuote(d.pickup, d.dropoff, String(d.weightBand ?? ""), String(d.routeId ?? ""), d.mode === "hub_collect" ? "hub_collect" : "door",
    d.insured ? Math.max(0, Math.round(Number(d.declaredValueNgwee) || 0)) : 0);
  return { totalNgwee: q.totalNgwee, firstMileNgwee: q.firstMileNgwee, linehaulNgwee: q.linehaulNgwee, lastMileNgwee: q.lastMileNgwee, serviceFeeNgwee: q.sendingNgwee,
    insuranceNgwee: q.insuranceNgwee, etaMin: q.etaMin, from: q.route.originHubName, to: q.route.destHubName, approximate: q.approximate };
});

/* ================================================================ hub & operator staff */

type Actor = { uid: string; admin: boolean };
function actor(req: CallableRequest): Actor {
  if (!req.auth) throw new HttpsError("unauthenticated", "Sign in first.");
  const role = req.auth.token.admin as string | undefined;
  return { uid: req.auth.uid, admin: role === "super_admin" || role === "operations" };
}
async function hubFor(a: Actor, hubId: string) {
  const h = (await db.doc(`hubs/${hubId}`).get()).data() as (Hub & { address?: string }) | undefined;
  if (!h || (!a.admin && !(h.staffUids ?? []).includes(a.uid))) throw new HttpsError("permission-denied", "You don't work at this hub.");
  return h;
}
async function opStaff(a: Actor, operatorId: string) {
  if (a.admin) return true;
  return ((await db.doc(`transportOperators/${operatorId}`).get()).get("staffUids") ?? []).includes(a.uid);
}
const tl = (tx: Transaction, id: string, event: string, by: string, extra: Record<string, unknown> = {}) =>
  tx.set(db.collection(`parcels/${id}/timeline`).doc(), { event, by, at: FieldValue.serverTimestamp(), ...extra });
function move(tx: Transaction, id: string, from: ParcelStatus, to: ParcelStatus, extra: Record<string, unknown> = {}) {
  if (!canMoveParcel(from, to)) throw new HttpsError("failed-precondition", `A ${from} parcel can't become ${to}.`);
  tx.update(parcelRef(id), { status: to, [`timeline.${to}`]: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(), ...extra });
}

/** Hubs and operators this person works for (drives the hub console). */
export const hub_mine = onCall(async (req) => {
  const a = actor(req);
  const [hubs, ops] = await Promise.all([
    a.admin ? db.collection("hubs").limit(200).get() : db.collection("hubs").where("staffUids", "array-contains", a.uid).get(),
    a.admin ? db.collection("transportOperators").limit(200).get() : db.collection("transportOperators").where("staffUids", "array-contains", a.uid).get()]);
  return { admin: a.admin, enabled: await intertownEnabled(),
    hubs: hubs.docs.map((d) => ({ hubId: d.id, name: d.get("name"), city: cityOf(d.data() as any)?.name ?? d.get("cityId"), status: d.get("status") })),
    operators: ops.docs.map((d) => ({ operatorId: d.id, name: d.get("name"), status: d.get("status") })) };
});

/** Parcels in a hub's custody or on their way to it, open manifests, and last-mile hand-overs (with the pickup PIN). */
export const hub_board = onCall(async (req) => {
  const a = actor(req); const hubId = str(req.data?.hubId, "hub", 80); await hubFor(a, hubId);
  const [atOrigin, inbound, atDest, outbound, mOut, mIn] = await Promise.all([
    db.collection("parcels").where("intertown.originHubId", "==", hubId).where("status", "in", ["IN_TRANSIT", "AT_ORIGIN_HUB"]).limit(500).get(),
    db.collection("parcels").where("intertown.destHubId", "==", hubId).where("status", "==", "IN_TRANSIT_INTERTOWN").limit(500).get(),
    db.collection("parcels").where("intertown.destHubId", "==", hubId).where("status", "==", "AT_DESTINATION_HUB").limit(500).get(),
    db.collection("parcels").where("intertown.destHubId", "==", hubId).where("leg", "==", "last_mile").where("status", "in", ["AWAITING_RIDER", "RIDER_ASSIGNED"]).limit(500).get(),
    db.collection("manifests").where("originHubId", "==", hubId).where("status", "in", ["OPEN", "DEPARTED"]).limit(50).get(),
    db.collection("manifests").where("destHubId", "==", hubId).where("status", "in", ["DEPARTED", "ARRIVED"]).limit(50).get()]);
  const row = (d: FirebaseFirestore.QueryDocumentSnapshot) => ({ parcelId: d.id, status: d.get("status"), leg: d.get("leg"), receiver: d.get("receiver.name"), weightBand: d.get("weightBand"),
    description: d.get("description"), manifestId: d.get("manifestId") ?? null, mode: d.get("intertown.mode"), routeId: d.get("intertown.routeId"), exception: d.get("intertown.exception") ?? null });
  const pins = await Promise.all(outbound.docs.map((d) => db.doc(`parcels/${d.id}/private/pickup`).get()));
  const man = (d: FirebaseFirestore.QueryDocumentSnapshot) => ({ manifestId: d.id, status: d.get("status"), routeId: d.get("routeId"), vehicle: d.get("vehicle"), driver: d.get("driver"),
    parcels: (d.get("parcelIds") ?? []).length, received: (d.get("receivedIds") ?? []).length, departedAt: ms(d.get("departedAt")), arrivedAt: ms(d.get("arrivedAt")) });
  return { incomingFirstMile: atOrigin.docs.filter((d) => d.get("status") === "IN_TRANSIT").map(row), awaitingLoad: atOrigin.docs.filter((d) => d.get("status") === "AT_ORIGIN_HUB").map(row),
    inbound: inbound.docs.map(row), atHub: atDest.docs.map(row),
    lastMile: outbound.docs.map((d, i) => ({ ...row(d), riderName: d.get("riderName") ?? null, pickupPin: pins[i].get("pin") ?? null })),
    manifestsOut: mOut.docs.map(man), manifestsIn: mIn.docs.map(man) };
});

/**
 * Origin hub receives a parcel from the first-mile rider (scan or typed tracking number). This is the first leg's
 * proof of delivery: the parcel is now in the hub's custody and the rider's first-mile earnings are released.
 */
export async function receiveFirstMile(parcelId: string, hubId: string, by: string, note?: string) {
  return db.runTransaction(async (tx) => {
    const p = (await tx.get(parcelRef(parcelId))).data();
    if (!p) throw new HttpsError("not-found", "Parcel not found.");
    const s = scanMeaning(p as any, hubId);
    if ("problem" in s || s.action !== "receive_first_mile") throw new HttpsError("failed-precondition", "problem" in s ? s.problem : "This parcel isn't arriving from a rider.");
    const guard = db.doc(`escrow_releases/parcel_${parcelId}_first_mile`);
    const riderUid = p.riderUid as string;
    const [g, wSnap] = await Promise.all([tx.get(guard), tx.get(db.doc(`riderWallets/${riderUid}`))]);
    if (g.exists) throw new HttpsError("already-exists", "Already received.");
    const w = wSnap.data() ?? {}, f = p.fees;
    const earn = f.riderEarningsNgwee ?? 0, fund = f.socialFundNgwee ?? 0, fee = f.platformFeeNgwee ?? 0;
    const L = (leg: any, party: any, amount: number, extra: any = {}) => amount > 0 && writeLedger(tx, { kind: "parcel", orderId: parcelId, type: "RELEASED", leg, party, amountNgwee: amount, by, note: "first mile", ...extra });
    L("platform_fee", "platform", fee);
    L("rider_earnings", "rider", earn, { partyUid: riderUid, balanceBefore: w.availableNgwee ?? 0, balanceAfter: (w.availableNgwee ?? 0) + earn });
    L("social_fund", "rider_social_fund", fund, { partyUid: riderUid });
    tx.set(db.doc(`riderWallets/${riderUid}`), { availableNgwee: (w.availableNgwee ?? 0) + earn, pendingNgwee: Math.max(0, (w.pendingNgwee ?? 0) - earn),
      socialFundNgwee: (w.socialFundNgwee ?? 0) + fund, lifetimeNgwee: (w.lifetimeNgwee ?? 0) + earn, completedDeliveries: (w.completedDeliveries ?? 0) + 1,
      activeCount: Math.max(0, (w.activeCount ?? 1) - 1), todayNetNgwee: FieldValue.increment(earn), todayDeliveries: FieldValue.increment(1), lastUpdated: FieldValue.serverTimestamp() }, { merge: true });
    tx.set(db.doc(`riderPresence/${riderUid}`), { activeCount: FieldValue.increment(-1) }, { merge: true });
    tx.set(db.collection(`ledgers/${riderUid}/entries`).doc(), { type: "delivery_credit", kind: "parcel", orderId: parcelId, gross: f.deliveryNgwee, platformFee: fee, socialLevy: fund, net: earn,
      bonus: 0, insurancePremium: 0, km: p.distanceKm ?? 0, pickup: p.pickup?.address ?? "", dropoff: p.dropoff?.address ?? "", pickupArea: p.pickup?.neighbourhood ?? "", dropArea: p.intertown.originHubName ?? "hub",
      item: p.description, podUrl: null, override: false, at: FieldValue.serverTimestamp() });
    tx.set(db.collection("socialFundTransactions").doc(), { riderUid, kind: "parcel", orderId: parcelId, amountNgwee: fund, type: "CONTRIBUTION", at: FieldValue.serverTimestamp() });
    if (fee) tx.set(db.doc(`platformRevenue/rev_firstmile_parcel_${parcelId}`), { source: "parcel_fees", kind: "parcel", orderId: parcelId, amountNgwee: fee, breakdown: { platform_fee: fee }, at: FieldValue.serverTimestamp() });
    tx.create(guard, { kind: "parcel", orderId: parcelId, leg: "first_mile", riderUid, riderEarningsNgwee: earn, socialFundNgwee: fund, hubId, by, at: FieldValue.serverTimestamp() });
    // The parcel's current-leg fee snapshot becomes the last mile's, so the existing delivery-code release pays the last-mile rider.
    const lm = f.intertown?.lastMile;
    move(tx, parcelId, "IN_TRANSIT", "AT_ORIGIN_HUB", { leg: "linehaul", riderUid: null, riderName: null, riderPlate: null, custody: { hubId, since: Timestamp.now() },
      firstMile: { riderUid, riderName: p.riderName ?? null, earningsNgwee: earn, releasedAt: Timestamp.now() },
      "fees.deliveryNgwee": lm?.deliveryNgwee ?? 0, "fees.riderEarningsNgwee": lm?.riderEarningsNgwee ?? 0, "fees.platformFeeNgwee": lm?.platformFeeNgwee ?? 0, "fees.socialFundNgwee": lm?.socialFundNgwee ?? 0 });
    tl(tx, parcelId, "HUB_RECEIVED", by, { hubId, hubName: p.intertown.originHubName ?? null, note: note ?? null });
    return { parcelId, status: "AT_ORIGIN_HUB", riderUid, releasedNgwee: earn };
  });
}

/** One scan endpoint for the hub console: does whatever the scan means at this hub right now. */
export const hub_scan = onCall({ secrets: SECRETS }, async (req) => {
  const a = actor(req); const hubId = str(req.data?.hubId, "hub", 80); await hubFor(a, hubId);
  const parcelId = parseScan(req.data?.code);
  const p = (await parcelRef(parcelId).get()).data();
  if (!p) throw new HttpsError("not-found", "No parcel with that code.");
  const s = scanMeaning(p as any, hubId);
  if ("problem" in s) return { parcelId, action: null, problem: s.problem, status: p.status };
  if (s.action === "receive_first_mile") return { action: s.action, ...(await receiveFirstMile(parcelId, hubId, a.uid)) };
  if (s.action === "receive_linehaul") return { action: s.action, ...(await receiveLinehaul(parcelId, hubId, a.uid, req.data?.damaged === true)) };
  return { parcelId, action: s.action, status: p.status, manifestId: p.manifestId ?? null };
});

/** Labels carry the tracking number as a QR (plain "PCL-XXXXXXX" or a tracking URL ending in it). */
export function parseScan(code: unknown) {
  const m = String(code ?? "").toUpperCase().match(/PCL-[A-Z0-9]{5,10}/);
  if (!m) throw new HttpsError("invalid-argument", "That isn't a SeloNaChipa tracking number.");
  return m[0];
}

/* ---------------------------------------------------------------- manifests */

export const manifest_create = onCall(async (req) => {
  const a = actor(req); const routeId = str(req.data?.routeId, "route", 80);
  const { r, origin, dest, op } = await loadRoute(routeId);
  if (!r) throw new HttpsError("not-found", "Route not found.");
  const problem = routeProblem(r, true, origin, dest, op as any);
  if (problem) throw new HttpsError("failed-precondition", problem);
  if (!a.admin && !(origin!.staffUids ?? []).includes(a.uid) && !(await opStaff(a, r.operatorId))) throw new HttpsError("permission-denied", "Only the origin hub or the operator can open a manifest.");
  const plate = String(req.data?.vehiclePlate ?? "").trim().toUpperCase().slice(0, 15);
  const driverName = String(req.data?.driverName ?? "").trim().slice(0, 60), driverPhone = normaliseMsisdn(req.data?.driverPhone);
  if (plate.length < 3 || driverName.length < 2 || !driverPhone) throw new HttpsError("invalid-argument", "Enter the vehicle plate, driver's name and driver's phone.");
  const ref = db.collection("manifests").doc();
  const id = `MNF-${ref.id.slice(0, 8).toUpperCase()}`;
  await db.doc(`manifests/${id}`).create({ routeId, operatorId: r.operatorId, originHubId: r.originHubId, destHubId: r.destHubId, originHubName: origin!.name, destHubName: dest!.name,
    vehicle: { plate }, driver: { name: driverName, phone: driverPhone }, status: "OPEN", parcelIds: [], receivedIds: [], damagedIds: [], createdBy: a.uid, createdAt: FieldValue.serverTimestamp() });
  return { manifestId: id };
});

async function manifestFor(a: Actor, id: string, side: "origin" | "dest") {
  const m = (await db.doc(`manifests/${id}`).get()).data();
  if (!m) throw new HttpsError("not-found", "Manifest not found.");
  const hub = (await db.doc(`hubs/${side === "origin" ? m.originHubId : m.destHubId}`).get()).data();
  if (!a.admin && !(hub?.staffUids ?? []).includes(a.uid) && !(await opStaff(a, m.operatorId))) throw new HttpsError("permission-denied", "You can't change this manifest.");
  return m;
}

/** Load (scan on) or unload a parcel. A parcel can be on one manifest only, enforced in the transaction. */
export const manifest_load = onCall(async (req) => {
  const a = actor(req); const id = str(req.data?.manifestId, "manifest", 20); await manifestFor(a, id, "origin");
  const parcelId = parseScan(req.data?.code ?? req.data?.parcelId); const unload = req.data?.unload === true;
  return db.runTransaction(async (tx) => {
    const [ms_, ps] = await Promise.all([tx.get(db.doc(`manifests/${id}`)), tx.get(parcelRef(parcelId))]);
    const m = ms_.data()!, p = ps.data();
    if (!p) throw new HttpsError("not-found", "Parcel not found.");
    if (unload) {
      if (m.status !== "OPEN" || p.manifestId !== id) throw new HttpsError("failed-precondition", "This parcel isn't loaded on this open manifest.");
      tx.update(db.doc(`manifests/${id}`), { parcelIds: FieldValue.arrayRemove(parcelId) }); tx.update(parcelRef(parcelId), { manifestId: null });
      tl(tx, parcelId, "MANIFEST_UNLOADED", a.uid, { manifestId: id });
      return { parcelId, loaded: false, count: (m.parcelIds ?? []).length - 1 };
    }
    if (p.manifestId === id) return { parcelId, loaded: true, count: (m.parcelIds ?? []).length, already: true };
    const problem = loadProblem(p as any, m as any);
    if (problem) throw new HttpsError("failed-precondition", problem);
    tx.update(db.doc(`manifests/${id}`), { parcelIds: FieldValue.arrayUnion(parcelId) }); tx.update(parcelRef(parcelId), { manifestId: id });
    tl(tx, parcelId, "MANIFEST_LOADED", a.uid, { manifestId: id });
    return { parcelId, loaded: true, count: (m.parcelIds ?? []).length + 1 };
  });
});

/** Vehicle leaves: every loaded parcel goes in transit between towns. */
export const manifest_depart = onCall(async (req) => {
  const a = actor(req); const id = str(req.data?.manifestId, "manifest", 20); const m = await manifestFor(a, id, "origin");
  if (!canMoveManifest(m.status, "DEPARTED")) throw new HttpsError("failed-precondition", "This manifest can't depart.");
  if (!(m.parcelIds ?? []).length) throw new HttpsError("failed-precondition", "Load at least one parcel first.");
  await db.runTransaction(async (tx) => {
    const ps = await Promise.all((m.parcelIds as string[]).map((pid) => tx.get(parcelRef(pid))));
    for (const s of ps) {
      if (s.get("status") !== "AT_ORIGIN_HUB" || s.get("manifestId") !== id) throw new HttpsError("failed-precondition", `${s.id} is no longer at the hub. Unload it first.`);
      move(tx, s.id, "AT_ORIGIN_HUB", "IN_TRANSIT_INTERTOWN", { custody: { manifestId: id, operatorId: m.operatorId, since: Timestamp.now() } });
      tl(tx, s.id, "LINEHAUL_DEPARTED", a.uid, { manifestId: id, hubName: m.originHubName });
    }
    tx.update(db.doc(`manifests/${id}`), { status: "DEPARTED", departedAt: FieldValue.serverTimestamp(), departedBy: a.uid });
  });
  return { status: "DEPARTED", parcels: m.parcelIds.length };
});

export const manifest_arrive = onCall(async (req) => {
  const a = actor(req); const id = str(req.data?.manifestId, "manifest", 20); const m = await manifestFor(a, id, "dest");
  if (!canMoveManifest(m.status, "ARRIVED")) throw new HttpsError("failed-precondition", "This manifest isn't on the road.");
  await db.doc(`manifests/${id}`).update({ status: "ARRIVED", arrivedAt: FieldValue.serverTimestamp(), arrivedBy: a.uid });
  return { status: "ARRIVED" };
});

/** Destination hub scans a parcel off the vehicle. Door delivery → last mile dispatched; hub collection → code sent to the receiver. */
export async function receiveLinehaul(parcelId: string, hubId: string, by: string, damaged = false, late = false) {
  const out = await db.runTransaction(async (tx) => {
    const p = (await tx.get(parcelRef(parcelId))).data();
    if (!p) throw new HttpsError("not-found", "Parcel not found.");
    const s = scanMeaning(p as any, hubId);
    if ("problem" in s || s.action !== "receive_linehaul") throw new HttpsError("failed-precondition", "problem" in s ? s.problem : "This parcel isn't arriving on a manifest.");
    const m = p.manifestId ? (await tx.get(db.doc(`manifests/${p.manifestId}`))).data() : null;
    if (!m || !(late ? ["DEPARTED", "ARRIVED", "CLOSED"] : ["DEPARTED", "ARRIVED"]).includes(m.status)) throw new HttpsError("failed-precondition", "Mark the vehicle as arrived first.");
    const door = p.intertown.mode !== "hub_collect";
    move(tx, parcelId, "IN_TRANSIT_INTERTOWN", "AT_DESTINATION_HUB", { leg: door ? "last_mile" : "hub_collect", custody: { hubId, since: Timestamp.now() },
      ...(damaged ? { "intertown.exception": "damaged" } : {}) });
    tx.update(db.doc(`manifests/${p.manifestId}`), { receivedIds: FieldValue.arrayUnion(parcelId), ...(damaged ? { damagedIds: FieldValue.arrayUnion(parcelId) } : {}),
      ...(m.status === "DEPARTED" && !late ? { status: "ARRIVED", arrivedAt: FieldValue.serverTimestamp(), arrivedBy: by } : {}) });
    tl(tx, parcelId, "HUB_RECEIVED", by, { hubId, hubName: p.intertown.destHubName ?? null, manifestId: p.manifestId, note: damaged ? "Arrived damaged" : null });
    return { door, p };
  });
  if (out.door) await dispatchLastMile(parcelId);
  else await sendCollectionCode(parcelId);
  return { parcelId, status: out.door ? "AWAITING_RIDER" : "AT_DESTINATION_HUB", damaged };
}

/** Last mile: same parcel, now from the destination hub to the receiver; a new pickup PIN for the hub hand-over. */
export async function dispatchLastMile(parcelId: string) {
  const p = (await parcelRef(parcelId).get()).data();
  if (!p || p.status !== "AT_DESTINATION_HUB" || p.leg !== "last_mile") return;
  const dest = (await db.doc(`hubs/${p.intertown.destHubId}`).get()).data() as Hub & { address?: string };
  const city = cityOf(dest);
  const { parcelStop } = await import("../parcels");
  const from = parcelStop(hubStop(dest), "destination hub");
  await db.runTransaction(async (tx) => {
    const cur = (await tx.get(parcelRef(parcelId))).data();
    if (cur?.status !== "AT_DESTINATION_HUB") return;
    move(tx, parcelId, "AT_DESTINATION_HUB", "AWAITING_RIDER", { pickup: from, dropoff: cur.finalDropoff,
      cityId: city?.id ?? dest.cityId, cityName: city?.name ?? dest.cityId, notifiedRiders: [], broadcastRound: 0, distanceKm: cur.fees?.intertown?.lastMile?.distanceKm ?? cur.distanceKm,
      etaMin: cur.fees?.intertown?.lastMile?.etaMin ?? cur.etaMin, codeSummary: null });
    tx.set(db.doc(`parcels/${parcelId}/private/pickup`), { senderUid: cur.senderUid, pin: generatePickupPin(), attempts: 0, hubId: cur.intertown.destHubId });
    tl(tx, parcelId, "LAST_MILE_DISPATCHED", "system", { hubName: cur.intertown.destHubName ?? null });
  });
  const { broadcastParcel } = await import("../parcels");
  await broadcastParcel(parcelId);
}

/** Hub collection: a one-time 5-digit code by SMS to the receiver; stored as a hash, plus encrypted so a resend repeats it. */
async function sendCollectionCode(parcelId: string) {
  const p = (await parcelRef(parcelId).get()).data();
  if (!p) return;
  const ref = db.doc(`parcels/${parcelId}/private/hubCollect`), cur = (await ref.get()).data();
  // Resending repeats the same code unless it was locked by wrong tries.
  const { openCode, sealCode } = await import("../rails/store");
  const again = cur && Number(cur.attempts ?? 0) < 5 ? openCode(cur.enc, 5) : null;
  const code = again ?? generateDeliveryCode();
  await ref.set({ hash: hash(`${parcelId}|${code}`), enc: again ? cur!.enc : sealCode(code), attempts: again ? Number(cur!.attempts ?? 0) : 0, issuedAt: FieldValue.serverTimestamp() });
  const { sendSms } = await import("../sms");
  await sendSms(p.receiver.msisdn, `SeloNaChipa: collection code ${code} for parcel ${parcelId}, ready at ${smsName(p.intertown.destHubName, 30)}. Bring ID. Don't share the code until you have the parcel.`, { eventType: "HUB_COLLECTION", referenceId: parcelId, sensitive: true })
    .catch(() => undefined);
  if (p.receiver?.uid) await notify(p.receiver.uid, "Parcel ready to collect", `At ${p.intertown.destHubName}. Your collection code was sent by SMS.`, "PARCEL_UPDATE", `selo://parcels/${parcelId}`).catch(() => undefined);
}

/** Receiver collects at the destination hub: hub staff enter the code → parcel completed, service fee and insurance released. */
export const hub_collect = onCall({ secrets: SECRETS }, async (req) => {
  const a = actor(req); const hubId = str(req.data?.hubId, "hub", 80); await hubFor(a, hubId);
  const parcelId = parseScan(req.data?.parcelId); const code = String(req.data?.code ?? "").replace(/\D/g, "");
  if (req.data?.resend === true) { await sendCollectionCode(parcelId); return { resent: true }; }
  const res = await db.runTransaction(async (tx) => {
    const [ps, cs, g] = await Promise.all([tx.get(parcelRef(parcelId)), tx.get(db.doc(`parcels/${parcelId}/private/hubCollect`)), tx.get(releaseGuard("parcel", parcelId))]);
    const p = ps.data(), c = cs.data();
    if (!p || p.intertown?.destHubId !== hubId || p.status !== "AT_DESTINATION_HUB" || p.leg !== "hub_collect") throw new HttpsError("failed-precondition", "This parcel isn't waiting for collection here.");
    if (!c || g.exists) throw new HttpsError("failed-precondition", "No collection code is active. Resend it.");
    if ((c.attempts ?? 0) >= 5) throw new HttpsError("resource-exhausted", "Too many wrong codes. Resend a new code to the receiver.");
    if (c.hash !== hash(`${parcelId}|${code}`)) { tx.update(cs.ref, { attempts: (c.attempts ?? 0) + 1, ...((c.attempts ?? 0) >= 4 ? { enc: FieldValue.delete() } : {}) }); return { ok: false, left: 4 - (c.attempts ?? 0) }; }
    const f = p.fees, sending = f.sendingNgwee - (p.creditAppliedNgwee ?? 0);
    const L = (leg: any, amount: number) => amount > 0 && writeLedger(tx, { kind: "parcel", orderId: parcelId, type: "RELEASED", leg, party: "platform", amountNgwee: amount, by: a.uid, note: "hub collection" });
    L("sending_fee", sending); L("insurance", f.insuranceNgwee);
    tx.set(db.doc(`platformRevenue/rev_release_parcel_${parcelId}`), { source: "parcel_fees", kind: "parcel", orderId: parcelId, amountNgwee: sending + (f.insuranceNgwee ?? 0),
      breakdown: { sending_fee: sending, insurance: f.insuranceNgwee ?? 0 }, at: FieldValue.serverTimestamp() });
    tx.create(releaseGuard("parcel", parcelId), { kind: "parcel", orderId: parcelId, riderUid: null, riderEarningsNgwee: 0, socialFundNgwee: 0, override: false, by: a.uid, hubId, at: FieldValue.serverTimestamp() });
    move(tx, parcelId, "AT_DESTINATION_HUB", "COMPLETED", { escrowStatus: "RELEASED", deliveredAt: FieldValue.serverTimestamp(), "timeline.DELIVERED": FieldValue.serverTimestamp(),
      verification: { method: "hub_collection_code", hubId, by: a.uid, verifiedAt: Timestamp.now() } });
    tx.delete(cs.ref);
    tl(tx, parcelId, "COLLECTED_AT_HUB", a.uid, { hubId, hubName: p.intertown.destHubName ?? null });
    return { ok: true, sender: p.senderUid };
  });
  if (!res.ok) throw new HttpsError("permission-denied", `Wrong code. ${(res as any).left} attempts left.`);
  await notify((res as any).sender, "Parcel collected", `${parcelId} was collected at the hub.`, "PARCEL_UPDATE", `selo://parcels/${parcelId}`).catch(() => undefined);
  return { status: "COMPLETED" };
});

/**
 * Close a manifest at the destination: reconcile loaded vs received. Received parcels release line-haul (operator
 * payout + SeloNaChipa margin, once per parcel). Missing parcels are flagged and raised to operations; damaged ones too.
 */
export const manifest_close = onCall(async (req) => {
  const a = actor(req); const id = str(req.data?.manifestId, "manifest", 20); const m = await manifestFor(a, id, "dest");
  if (!canMoveManifest(m.status, "CLOSED")) throw new HttpsError("failed-precondition", "Only an arrived manifest can be closed.");
  const rec = reconcile(m.parcelIds ?? [], m.receivedIds ?? [], m.damagedIds ?? []);
  let paidNgwee = 0;
  for (const pid of rec.received) paidNgwee += await releaseLinehaul(pid, m.operatorId, a.uid);
  for (const pid of rec.missing) {
    await parcelRef(pid).update({ "intertown.exception": "missing", updatedAt: FieldValue.serverTimestamp() });
    await db.collection(`parcels/${pid}/timeline`).add({ event: "MISSING_ON_MANIFEST", by: a.uid, manifestId: id, at: FieldValue.serverTimestamp() });
  }
  if (rec.missing.length || rec.damaged.length)
    await db.collection("opsAlerts").add({ type: "MANIFEST_EXCEPTION", manifestId: id, missing: rec.missing, damaged: rec.damaged, operatorId: m.operatorId, createdAt: FieldValue.serverTimestamp() });
  await db.doc(`manifests/${id}`).update({ status: "CLOSED", closedAt: FieldValue.serverTimestamp(), closedBy: a.uid, reconciliation: rec, linehaulReleasedNgwee: paidNgwee });
  return { ...rec, linehaulReleasedNgwee: paidNgwee };
});

export async function releaseLinehaul(parcelId: string, operatorId: string, by: string): Promise<number> {
  return db.runTransaction(async (tx) => {
    const guard = db.doc(`escrow_releases/parcel_${parcelId}_linehaul`);
    const [g, ps] = await Promise.all([tx.get(guard), tx.get(parcelRef(parcelId))]);
    const it = ps.get("fees.intertown");
    if (g.exists || !it) return 0;
    if (it.operatorNgwee > 0) writeLedger(tx, { kind: "parcel", orderId: parcelId, type: "RELEASED", leg: "operator_payout", party: "operator", partyUid: operatorId, amountNgwee: it.operatorNgwee, by });
    if (it.linehaulMarginNgwee > 0) {
      writeLedger(tx, { kind: "parcel", orderId: parcelId, type: "RELEASED", leg: "linehaul_fee", party: "platform", amountNgwee: it.linehaulMarginNgwee, by });
      tx.set(db.doc(`platformRevenue/rev_linehaul_parcel_${parcelId}`), { source: "linehaul_margin", kind: "parcel", orderId: parcelId, amountNgwee: it.linehaulMarginNgwee, at: FieldValue.serverTimestamp() });
    }
    tx.set(db.doc(`transportOperators/${operatorId}`), { balanceNgwee: FieldValue.increment(it.operatorNgwee), earnedNgwee: FieldValue.increment(it.operatorNgwee) }, { merge: true });
    tx.set(db.collection(`transportOperators/${operatorId}/entries`).doc(), { type: "LINEHAUL", parcelId, amountNgwee: it.operatorNgwee, by, at: FieldValue.serverTimestamp() });
    tx.create(guard, { kind: "parcel", orderId: parcelId, leg: "linehaul", operatorId, operatorNgwee: it.operatorNgwee, marginNgwee: it.linehaulMarginNgwee, by, at: FieldValue.serverTimestamp() });
    tx.update(parcelRef(parcelId), { "intertown.linehaulReleased": true });
    return it.operatorNgwee as number;
  });
}

export const manifest_get = onCall(async (req) => {
  const a = actor(req); const id = str(req.data?.manifestId, "manifest", 20);
  const m = (await db.doc(`manifests/${id}`).get()).data();
  if (!m) throw new HttpsError("not-found", "Manifest not found.");
  const [o, d] = await Promise.all([db.doc(`hubs/${m.originHubId}`).get(), db.doc(`hubs/${m.destHubId}`).get()]);
  const staff = [...(o.get("staffUids") ?? []), ...(d.get("staffUids") ?? [])];
  if (!a.admin && !staff.includes(a.uid) && !(await opStaff(a, m.operatorId))) throw new HttpsError("permission-denied", "You can't see this manifest.");
  const ps = (m.parcelIds ?? []).length ? await db.getAll(...(m.parcelIds as string[]).map((x) => parcelRef(x))) : [];
  return { manifest: { manifestId: id, ...m, createdAt: ms(m.createdAt), departedAt: ms(m.departedAt), arrivedAt: ms(m.arrivedAt), closedAt: ms(m.closedAt) },
    parcels: ps.map((s) => ({ parcelId: s.id, status: s.get("status"), weightBand: s.get("weightBand"), receiver: s.get("receiver.name"), description: s.get("description"),
      received: (m.receivedIds ?? []).includes(s.id), damaged: (m.damagedIds ?? []).includes(s.id), exception: s.get("intertown.exception") ?? null })) };
});

/* ================================================================ back office */

const admin = (req: CallableRequest) => requireAdmin(req, "operations");

export const admin_intertownOverview = onCall(async (req) => {
  requireAdmin(req, "operations", "finance", "analyst");
  const [cfg, hubs, ops, routes, mans, exceptions] = await Promise.all([cfgRef().get(), db.collection("hubs").limit(500).get(), db.collection("transportOperators").limit(500).get(),
    db.collection("linehaulRoutes").limit(500).get(), db.collection("manifests").orderBy("createdAt", "desc").limit(100).get(),
    db.collection("parcels").where("intertown.exception", "in", ["missing", "damaged"]).limit(200).get()]);
  return { enabled: cfg.get("enabled") === true,
    hubs: hubs.docs.map((d) => ({ hubId: d.id, ...d.data(), city: cityOf(d.data() as any)?.name ?? d.get("cityId"), createdAt: ms(d.get("createdAt")), updatedAt: ms(d.get("updatedAt")) })),
    operators: ops.docs.map((d) => ({ operatorId: d.id, ...d.data(), createdAt: ms(d.get("createdAt")), updatedAt: ms(d.get("updatedAt")) })),
    routes: routes.docs.map((d) => ({ routeId: d.id, ...d.data(), createdAt: ms(d.get("createdAt")), updatedAt: ms(d.get("updatedAt")) })),
    manifests: mans.docs.map((d) => ({ manifestId: d.id, status: d.get("status"), routeId: d.get("routeId"), operatorId: d.get("operatorId"), parcels: (d.get("parcelIds") ?? []).length,
      received: (d.get("receivedIds") ?? []).length, createdAt: ms(d.get("createdAt")), departedAt: ms(d.get("departedAt")), closedAt: ms(d.get("closedAt")), reconciliation: d.get("reconciliation") ?? null })),
    exceptions: exceptions.docs.map((d) => ({ parcelId: d.id, status: d.get("status"), exception: d.get("intertown.exception"), manifestId: d.get("manifestId") ?? null })) };
});

/** The service switch. Turning it on needs at least one active route with active hubs and an active operator. */
export const admin_intertownToggle = onCall(async (req) => {
  const a = admin(req); const on = req.data?.enabled === true;
  if (on) {
    const routes = await db.collection("linehaulRoutes").where("status", "==", "active").limit(50).get();
    let ok = false;
    for (const r of routes.docs) { const L = await loadRoute(r.id); if (!routeProblem(L.r, true, L.origin, L.dest, L.op as any)) { ok = true; break; } }
    if (!ok) throw new HttpsError("failed-precondition", "Activate a transport operator, both hubs and a route first.");
  }
  await cfgRef().set({ enabled: on, updatedAt: FieldValue.serverTimestamp(), updatedBy: a.email }, { merge: true });
  await audit(a, "intertown.toggle", "logisticsConfig/intertown", null, { enabled: on });
  return { enabled: on };
});

/** Staff by SeloNaChipa phone number (resolved to their accounts) or account id; unknown numbers are refused. */
async function resolveStaff(d: any): Promise<string[]> {
  const ids = (Array.isArray(d.staffUids) ? d.staffUids : []).map((x: unknown) => String(x).trim()).filter((x: string) => /^[A-Za-z0-9_-]{6,128}$/.test(x));
  for (const raw of Array.isArray(d.staffPhones) ? d.staffPhones : []) {
    if (!String(raw).trim()) continue;
    const m = normaliseMsisdn(raw);
    const uid = m ? (await db.doc(`msisdnIndex/${m}`).get()).get("uid") : null;
    if (!uid) throw new HttpsError("invalid-argument", `${raw} isn't a registered SeloNaChipa number. Ask them to register in the app first.`);
    ids.push(uid);
  }
  return [...new Set<string>(ids)].slice(0, 50);
}

export const admin_hubSave = onCall(async (req) => {
  const a = admin(req); const d = req.data ?? {};
  const name = String(d.name ?? "").trim().slice(0, 80), lat = Number(d.lat), lng = Number(d.lng);
  if (name.length < 2) throw new HttpsError("invalid-argument", "Name the hub.");
  const city = Number.isFinite(lat) && Number.isFinite(lng) ? cityOf({ lat, lng }) : null;
  if (!city) throw new HttpsError("invalid-argument", "Pin the hub inside a city we serve.");
  const staffUids = await resolveStaff(d);
  const id = typeof d.hubId === "string" && /^hub_[a-z0-9_]{2,40}$/.test(d.hubId) ? d.hubId : `hub_${city.id}_${Date.now().toString(36)}`;
  const ref = db.doc(`hubs/${id}`), before = (await ref.get()).data() ?? null;
  const next = { name, cityId: city.id, lat, lng, address: String(d.address ?? "").slice(0, 200), phone: normaliseMsisdn(d.phone) ?? null, hours: String(d.hours ?? "").slice(0, 120),
    staffUids, status: d.status === "active" ? "active" : "inactive", updatedAt: FieldValue.serverTimestamp(), ...(before ? {} : { createdAt: FieldValue.serverTimestamp() }) };
  await ref.set(next, { merge: true });
  await audit(a, "intertown.hub.save", `hubs/${id}`, before, { ...next, updatedAt: null, createdAt: null });
  return { hubId: id };
});

export const admin_operatorSave = onCall(async (req) => {
  const a = admin(req); const d = req.data ?? {};
  const name = String(d.name ?? "").trim().slice(0, 80);
  if (name.length < 2) throw new HttpsError("invalid-argument", "Enter the operator's name.");
  const wallet = normaliseMsisdn(d.payoutWallet), phone = normaliseMsisdn(d.phone);
  if (!phone) throw new HttpsError("invalid-argument", "Enter the operator's phone.");
  const status = ["pending", "active", "suspended"].includes(d.status) ? d.status : "pending";
  if (status === "active" && !wallet) throw new HttpsError("invalid-argument", "An active operator needs a payout wallet.");
  const vehicles = (Array.isArray(d.vehicles) ? d.vehicles : []).slice(0, 100).map((v: any) => ({ plate: String(v?.plate ?? "").trim().toUpperCase().slice(0, 15), type: String(v?.type ?? "").slice(0, 30),
    capacityKg: Math.max(0, Math.round(Number(v?.capacityKg) || 0)) })).filter((v: any) => v.plate.length >= 3);
  const staffUids = await resolveStaff(d);
  const id = typeof d.operatorId === "string" && /^op_[a-z0-9_]{2,40}$/.test(d.operatorId) ? d.operatorId : `op_${name.toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 24)}_${Date.now().toString(36)}`;
  const ref = db.doc(`transportOperators/${id}`), before = (await ref.get()).data() ?? null;
  const next = { name, contactName: String(d.contactName ?? "").slice(0, 80), phone, payoutWallet: wallet, registrationNo: String(d.registrationNo ?? "").slice(0, 40), vehicles, staffUids, status,
    updatedAt: FieldValue.serverTimestamp(), ...(before ? {} : { createdAt: FieldValue.serverTimestamp(), balanceNgwee: 0, earnedNgwee: 0, paidOutNgwee: 0 }) };
  await ref.set(next, { merge: true });
  await audit(a, "intertown.operator.save", `transportOperators/${id}`, before ? { status: before.status, payoutWallet: before.payoutWallet } : null, { status, payoutWallet: wallet });
  return { operatorId: id };
});

export const admin_routeSave = onCall(async (req) => {
  const a = admin(req);
  const { route, problem } = cleanRoute(req.data);
  if (!route) throw new HttpsError("invalid-argument", problem!);
  const [o, d, op] = await Promise.all([db.doc(`hubs/${route.originHubId}`).get(), db.doc(`hubs/${route.destHubId}`).get(), db.doc(`transportOperators/${route.operatorId}`).get()]);
  if (!o.exists || !d.exists || !op.exists) throw new HttpsError("invalid-argument", "Unknown hub or operator.");
  if (o.get("cityId") === d.get("cityId")) throw new HttpsError("invalid-argument", "Inter-town routes connect two different cities.");
  if (route.status === "active") { const p = routeProblem(route, true, o.data() as Hub, d.data() as Hub, op.data() as any); if (p) throw new HttpsError("failed-precondition", p); }
  const id = typeof req.data?.routeId === "string" && /^rt_[a-z0-9_]{2,60}$/.test(req.data.routeId) ? req.data.routeId : `rt_${o.get("cityId")}_${d.get("cityId")}_${Date.now().toString(36)}`;
  const ref = db.doc(`linehaulRoutes/${id}`), before = (await ref.get()).data() ?? null;
  await ref.set({ ...route, originCityId: o.get("cityId"), destCityId: d.get("cityId"), updatedAt: FieldValue.serverTimestamp(), ...(before ? {} : { createdAt: FieldValue.serverTimestamp() }) }, { merge: true });
  await audit(a, "intertown.route.save", `linehaulRoutes/${id}`, before ? { status: before.status, baseNgwee: before.baseNgwee, perKgNgwee: before.perKgNgwee, operatorSharePct: before.operatorSharePct } : null,
    { status: route.status, baseNgwee: route.baseNgwee, perKgNgwee: route.perKgNgwee, operatorSharePct: route.operatorSharePct });
  return { routeId: id };
});

/** Pay an operator's released line-haul balance to its mobile money wallet. */
export const admin_operatorPayout = onCall({ secrets: SECRETS }, async (req) => {
  const a = requireAdmin(req, "finance");
  const id = str(req.data?.operatorId, "operator", 80);
  const ref = db.doc(`transportOperators/${id}`);
  const out = await db.runTransaction(async (tx) => {
    const op = (await tx.get(ref)).data();
    if (!op || !op.payoutWallet) throw new HttpsError("failed-precondition", "This operator has no payout wallet.");
    const amount = Math.min(op.balanceNgwee ?? 0, Math.round(Number(req.data?.amountNgwee) || (op.balanceNgwee ?? 0)));
    if (amount <= 0) throw new HttpsError("failed-precondition", "Nothing to pay.");
    const reference = `SELO-OPR-${id.slice(-10)}-${Date.now().toString(36)}`.toUpperCase();
    tx.update(ref, { balanceNgwee: FieldValue.increment(-amount), paidOutNgwee: FieldValue.increment(amount) });
    tx.set(ref.collection("entries").doc(), { type: "PAYOUT", amountNgwee: -amount, reference, by: a.email, at: FieldValue.serverTimestamp() });
    return { amount, reference, wallet: op.payoutWallet };
  });
  const { disburse } = await import("../escrow");
  await disburse(out.reference, "operator_payout", id, out.amount, out.wallet, undefined, { operatorId: id });
  await audit(a, "intertown.operator.payout", `transportOperators/${id}`, null, { amountNgwee: out.amount, reference: out.reference });
  return out;
});

/** Resolve a manifest exception: found (receive it now) or lost (dispute for refund / claim). */
export const admin_intertownResolve = onCall({ secrets: SECRETS }, async (req) => {
  const a = admin(req); const parcelId = parseScan(req.data?.parcelId);
  const p = (await parcelRef(parcelId).get()).data();
  if (!p?.intertown?.exception) throw new HttpsError("failed-precondition", "No open exception on this parcel.");
  const reason = String(req.data?.reason ?? "").trim().slice(0, 300);
  if (reason.length < 5) throw new HttpsError("invalid-argument", "Give a reason.");
  if (req.data?.outcome === "found") {
    if (p.status === "IN_TRANSIT_INTERTOWN") { await receiveLinehaul(parcelId, p.intertown.destHubId, a.uid, false, true); await releaseLinehaul(parcelId, p.intertown.operatorId, a.uid); }
    await parcelRef(parcelId).update({ "intertown.exception": null, "intertown.resolution": { outcome: "found", reason, by: a.email, at: Timestamp.now() } });
  } else if (req.data?.outcome === "lost") {
    await db.runTransaction(async (tx) => { const cur = (await tx.get(parcelRef(parcelId))).data()!; move(tx, parcelId, cur.status, "DISPUTED", { disputeReason: `Lost in transit: ${reason}`,
      "intertown.exception": "lost", "intertown.resolution": { outcome: "lost", reason, by: a.email, at: Timestamp.now() } }); });
  } else if (req.data?.outcome === "accept_damage") {
    await parcelRef(parcelId).update({ "intertown.exception": null, "intertown.resolution": { outcome: "accept_damage", reason, by: a.email, at: Timestamp.now() } });
  } else throw new HttpsError("invalid-argument", "outcome must be found, lost or accept_damage.");
  await audit(a, `intertown.exception.${req.data.outcome}`, `parcels/${parcelId}`, { exception: p.intertown.exception }, { reason });
  return { ok: true };
});

