/**
 * Franchise Phase 6 — Territory Partner commissions, overrides, reversals, earnings, statements and payouts.
 *
 * Collections (server-only; Firestore rules deny every client read and write):
 *   commissionSchedules/{id}              versioned per country; a new version takes over from its effective date, old ones are never edited
 *   franchiseRevenueEvents/{revenueId}    one territory stamp per platformRevenue record (created once; platformRevenue itself is never changed)
 *   franchiseCommissions/{id}             one line per partner, stream and revenue record; reversals are separate lines that point at the original
 *   partnerEarnings/{orgId}               running buckets: pending, held, withdrawable, requested, paid, reversed
 *   partnerPayouts/{id}                   payout requests, finance decisions, Lipila disbursement (reference SELO-FPO-…)
 *
 * Money rules (spec §5):
 *   - Commission comes only from platform revenue the platform actually earned and collected (platformRevenue), never from
 *     buyers, subscriptions or recruitment. Platform costs (rider target bonus) and pass-through insurance earn nothing.
 *   - The operating partner earns only while it has operating access to the territory at the time of the revenue.
 *   - A parent territory's partner may earn an override on a subordinate territory run by someone else, paid from the
 *     platform's share — never deducted from the subordinate partner.
 *   - Everything is pending for the hold period; disputes hold; refunds and cancellations reverse proportionately.
 *   - Franchise subscription money (franchiseLedger) is a separate ledger and is never netted against commissions.
 */
import { FieldValue, type Transaction } from "firebase-admin/firestore";
import { logger } from "firebase-functions/v2";
import { onDocumentCreated, onDocumentWritten } from "firebase-functions/v2/firestore";
import { HttpsError, type CallableRequest } from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { onCall } from "../activity";
import { db, DB_ID, LIPILA_API_KEY, SMS_SECRETS } from "../config";
import { normaliseMsisdn } from "../domain";
import { lipila } from "../lipila";
import { audit, notify } from "../util";
import { geoData, resolveZoneAt } from "../geozones/store";
import { areaChain, requireScopedAdmin } from "./scope";
import { assignmentInForce, partnerOperatingAccess, PARTNER_KIND } from "./admin";
import { can } from "./partnerModel";
import { applyPrecedence, referralLines, type PayerRole, type ReferralLine } from "./modules";
import {
  capShares, commissionLines, coversStream, DEFAULT_SCHEDULE, reversalAmount, revenueStreams, scheduleAt, scheduleProblems, STREAMS, territoryFor,
  type CommissionSchedule, type Stream,
} from "./partnerModel";

const DAY = 86_400_000;
const str = (v: unknown, max = 200) => String(v ?? "").trim().slice(0, max);
const ip = (r: CallableRequest) => r.rawRequest?.ip;
const SCHED = () => db.collection("commissionSchedules");
const EVENTS = () => db.collection("franchiseRevenueEvents");
const COMM = () => db.collection("franchiseCommissions");
const PAYOUTS = () => db.collection("partnerPayouts");
const EARN = (orgId: string) => db.doc(`partnerEarnings/${orgId}`);
/** Payouts above this need a Super Admin, not just finance. */
export const LARGE_PAYOUT_NGWEE = 5_000_000;

type Bucket = "pending" | "held" | "withdrawable" | "requested" | "paid" | "reversed" | "accrued";
function earn(tx: Transaction, orgId: string, delta: Partial<Record<Bucket, number>>, extra: Record<string, unknown> = {}) {
  const upd: Record<string, unknown> = { orgId, updatedAtMs: Date.now(), ...extra };
  for (const [k, v] of Object.entries(delta)) if (v) upd[`${k}Ngwee`] = FieldValue.increment(Math.round(v));
  tx.set(EARN(orgId), upd, { merge: true });
}
/** Which earnings bucket a line's remaining amount sits in. */
const bucketOf = (status: string): Bucket | null => status === "pending" ? "pending" : status === "held" ? "held" : status === "approved" ? "withdrawable" : null;

/* ------------------------------------------------------------------ schedules */

export async function loadSchedules(countryCode: string) {
  return (await SCHED().where("countryCode", "==", countryCode).get()).docs.map((d) => ({ id: d.id, ...d.data() }) as CommissionSchedule);
}
export async function currentSchedule(countryCode: string, atMs = Date.now()) {
  return scheduleAt(await loadSchedules(countryCode), countryCode, atMs);
}

function readSchedule(d: any, countryCode: string, fromMs: number): CommissionSchedule {
  const n = (v: unknown, dflt: number) => (v === undefined || v === null || v === "" ? dflt : Number(v));
  const rates = {} as Record<Stream, number>;
  for (const k of STREAMS) rates[k] = n(d?.ratesPct?.[k], DEFAULT_SCHEDULE.ratesPct[k]);
  return { id: "", countryCode, effectiveFromMs: fromMs, effectiveToMs: null, status: "active", ratesPct: rates,
    deductibleCostPct: n(d?.deductibleCostPct, DEFAULT_SCHEDULE.deductibleCostPct), parentOverridePct: n(d?.parentOverridePct, DEFAULT_SCHEDULE.parentOverridePct),
    parentOverrideEnabled: d?.parentOverrideEnabled === undefined ? DEFAULT_SCHEDULE.parentOverrideEnabled : !!d.parentOverrideEnabled,
    holdDays: n(d?.holdDays, DEFAULT_SCHEDULE.holdDays), minPayoutNgwee: n(d?.minPayoutNgwee, DEFAULT_SCHEDULE.minPayoutNgwee),
    withholdingTaxPct: n(d?.withholdingTaxPct, DEFAULT_SCHEDULE.withholdingTaxPct),
    // Referral basis: blank = the territory rate for that stream; the territory partner's share on referred lines (default 0).
    referralRatesPct: Object.fromEntries(Object.entries((d?.referralRatesPct ?? {}) as Record<string, unknown>).filter(([, v]) => v !== "" && v != null).map(([k, v]) => [k, Number(v)])),
    territoryShareWhenReferredPct: n(d?.territoryShareWhenReferredPct, 0) };
}

export const admin_commissionSchedules = onCall(async (req) => {
  await requireScopedAdmin(req, "finance", "operations", "analyst", "compliance");
  const cc = str(req.data?.countryCode || "ZM", 2).toUpperCase();
  const all = await loadSchedules(cc);
  return { schedules: all.sort((a, b) => b.effectiveFromMs - a.effectiveFromMs), current: scheduleAt(all, cc, Date.now())?.id ?? null, recommended: DEFAULT_SCHEDULE };
});

/**
 * Save a new schedule version (Super Admin). Never edits an existing version: the one in force is closed at the new
 * version's effective date. Earned commission keeps the schedule it was earned under. `useRecommended` applies the
 * recommended starting schedule (20% per stream, 10% parent override, 14-day hold, K100 minimum payout).
 */
export const admin_commissionSchedule_save = onCall(async (req) => {
  const a = await requireScopedAdmin(req, "super_admin" as any);
  const cc = str(req.data?.countryCode || "ZM", 2).toUpperCase();
  const fromMs = Math.max(Date.now(), Number(req.data?.effectiveFromMs) || Date.now());
  const s = readSchedule(req.data?.useRecommended ? DEFAULT_SCHEDULE : req.data, cc, fromMs);
  const problems = scheduleProblems(s);
  if (problems.length) throw new HttpsError("invalid-argument", problems.join(" "));
  const all = await loadSchedules(cc);
  const version = all.length + 1;
  const id = `${cc}_c${version}`;
  await db.runTransaction(async (tx) => {
    for (const p of all.filter((x) => x.status === "active" && (x.effectiveToMs == null || x.effectiveToMs > fromMs)))
      if (p.effectiveFromMs < fromMs) tx.update(SCHED().doc(p.id), { effectiveToMs: fromMs });
      else tx.update(SCHED().doc(p.id), { status: "retired", retiredBy: a.email, retiredAtMs: Date.now(), retiredReason: `Replaced by ${id} before it took effect` });
    const { id: _ignored, ...body } = s;
    tx.create(SCHED().doc(id), { ...body, version, note: str(req.data?.note, 300) || (req.data?.useRecommended ? "Recommended starting schedule" : ""), createdBy: a.email, createdAtMs: Date.now() });
  });
  await audit(a, "franchise.commission_schedule", `commissionSchedules/${id}`, null, { ...s, id }, ip(req));
  return { id };
});

export const admin_commissionSchedule_retire = onCall(async (req) => {
  const a = await requireScopedAdmin(req, "super_admin" as any);
  const id = str(req.data?.id, 40), reason = str(req.data?.reason, 300);
  if (reason.length < 5) throw new HttpsError("invalid-argument", "Give a reason.");
  const ref = SCHED().doc(id);
  const before = (await ref.get()).data();
  if (!before) throw new HttpsError("not-found", "Schedule not found.");
  await ref.update({ status: "retired", retiredBy: a.email, retiredAtMs: Date.now(), retiredReason: reason });
  await audit(a, "franchise.commission_schedule_retire", ref.path, before, { status: "retired", reason }, ip(req));
  return { ok: true };
});

/* ------------------------------------------------------------------ territory stamping */

type Point = { lat: number; lng: number };
const isPt = (p: any): p is Point => p && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lng));

/** Where a revenue record happened, and what kind of source it is. */
async function locate(r: Record<string, any>): Promise<{ sourceKind: string; sourceId: string; point: Point | null; isRestaurant: boolean } | null> {
  if (r.kind === "property" && r.orderId) {
    const t = (await db.doc(`propertyTxns/${r.orderId}`).get()).data();
    const l = t ? (await db.doc(`properties/${t.listingId}/private/main`).get()).data() : null;
    const g = l?.gps ?? t?.gps ?? null;
    return { sourceKind: "property", sourceId: String(r.orderId), point: isPt(g) ? { lat: Number(g.lat), lng: Number(g.lng) } : null, isRestaurant: false };
  }
  if (r.promoId) {
    const p = (await db.doc(`promotions/${r.promoId}`).get()).data() ?? {};
    const u = (await db.doc(`users/${r.sellerUid ?? p.sellerUid}`).get().catch(() => null))?.data() ?? {};
    const loc = u.storeLocation?.geo ?? (u.location ? { lat: u.location.latitude, lng: u.location.longitude } : null);
    return { sourceKind: "promotion", sourceId: String(r.promoId), point: isPt(loc) ? { lat: Number(loc.lat), lng: Number(loc.lng) } : null, isRestaurant: false };
  }
  if (r.rentalId || (r.source === "vehicle_subscription" && r.vehicleId)) return locateHire(r);
  if (r.source === "service_commission" || r.source === "vehicle_sales") return locateService(r);
  if (!r.orderId) return null;
  const id = String(r.orderId);
  // Rides and carpools carry no territory stamp (yet): they earn on the referral basis only.
  if (r.kind === "trip" || r.kind === "carpool") return { sourceKind: String(r.kind), sourceId: id, point: null, isRestaurant: false };
  if (r.kind === "parcel" || r.source === "parcel_fees" || r.source === "linehaul_margin") {
    const p = (await db.doc(`parcels/${id}`).get()).data();
    if (p) return { sourceKind: "parcel", sourceId: id, point: isPt(p.pickup) ? { lat: Number(p.pickup.lat), lng: Number(p.pickup.lng) } : null, isRestaurant: false };
  }
  const o = (await db.doc(`orders/${id}`).get()).data();
  if (!o) return { sourceKind: "order", sourceId: id, point: null, isRestaurant: false };
  const g = [o.branchGeo, o.pickupGeo, o.dropoffGeo].find(isPt) ?? null;
  return { sourceKind: "order", sourceId: id, point: g, isRestaurant: !!o.branchId || r.source === "order_collection_fees" };
}

/**
 * Car hire revenue: a rental (commission, booking or cancellation fee) or a vehicle's listing subscription. Placed by the
 * vehicle's geofence centre when the operator set one, otherwise by the vehicle's (or operator's) town matched to a city.
 */
async function locateHire(r: Record<string, any>): Promise<{ sourceKind: string; sourceId: string; point: Point | null; isRestaurant: boolean }> {
  const rental = r.rentalId ? (await db.doc(`rentals/${r.rentalId}`).get()).data() : null;
  const vehicleId = String(rental?.vehicleId ?? r.vehicleId ?? "");
  const v = vehicleId ? (await db.doc(`fleetVehicles/${vehicleId}`).get()).data() : null;
  const opUid = rental?.operatorUid ?? r.operatorUid ?? r.ownerUid ?? v?.ownerUid ?? v?.operatorUid;
  const op = opUid ? (await db.doc(`hireOperators/${opUid}`).get()).data() : null;
  const g = v?.geofence;
  const point = isPt(g) ? { lat: Number(g.lat), lng: Number(g.lng) } : await townPoint(v?.town ?? op?.town ?? null);
  return { sourceKind: r.rentalId ? "rental" : "hire_vehicle", sourceId: String(r.rentalId ?? vehicleId), point, isRestaurant: false };
}
/** Car services and sales: where the car was (mobile, roadside), otherwise the workshop or dealer: its pin, or its town. */
async function locateService(r: Record<string, any>): Promise<{ sourceKind: string; sourceId: string; point: Point | null; isRestaurant: boolean }> {
  const at = (g: any) => ({ lat: Number(g.lat), lng: Number(g.lng) });
  const job = r.jobId ? (await db.doc(`svcJobs/${r.jobId}`).get()).data() : null;
  const who = r.providerUid ?? (r.orderId ? (await db.doc(`vehicleOrders/${r.orderId}`).get()).get("dealerUid") : null); // older sale records don't name the dealer
  const p = who ? (await db.doc(`${r.jobId ? "svcProviders" : "dealers"}/${who}`).get()).data() : null;
  const g = [job?.location, p?.gps].find(isPt);
  return { sourceKind: r.jobId ? "service" : "vehicle", sourceId: String(r.jobId ?? r.orderId), point: g ? at(g) : await townPoint(p?.town ?? null), isRestaurant: false };
}
/** A town name → its city centre (Zones & cities), for records that only know the town. */
async function townPoint(town: unknown): Promise<Point | null> {
  const name = String(town ?? "").trim();
  if (!name) return null;
  for (const n of [...new Set([name, name.replace(/\b\w/g, (c) => c.toUpperCase())])]) {
    const c = (await db.collection("geoCities").where("name", "==", n).limit(1).get()).docs[0]?.data();
    if (c && isPt(c.centroid)) return { lat: Number(c.centroid.lat), lng: Number(c.centroid.lng) };
  }
  return null;
}

async function operatorOf(territoryId: string | null | undefined, atMs: number) {
  if (!territoryId) return null;
  const asg = await assignmentInForce(territoryId, atMs);
  const orgId = asg && asg.operatorType !== "platform" ? (asg.orgId as string) : null;
  const acc = orgId ? await partnerOperatingAccess(orgId, territoryId, atMs) : null;
  // streams: what the partner's business components cover in this territory (null = every stream).
  return { orgId, territoryId, hasAccess: !!acc?.allowed, streams: acc?.streams ?? null };
}

/**
 * Stamp one platformRevenue record with its territory and write commission lines. Idempotent: the event record is
 * created exactly once, in the same transaction as the lines and the earnings totals.
 */
export async function processRevenue(revenueId: string, r: Record<string, any>, nowMs = Date.now()) {
  const amount = Math.round(Number(r.amountNgwee ?? 0));
  if (!amount) return "zero";
  if (amount < 0) return reverseFromRefund(revenueId, r, amount, nowMs);
  if ((await EVENTS().doc(revenueId).get()).exists) return "duplicate";
  const where = await locate(r);
  const h = await geoData();
  const res = where?.point ? await resolveZoneAt(where.point.lat, where.point.lng).catch(() => null) : null;
  const chain = res ? areaChain(h as any, { zoneId: res.zoneId, cityId: res.cityId }) : [];
  const ts = chain.length ? (await db.collection("territories").where("status", "==", "active").get()).docs.map((d) => ({ id: d.id, ...d.data() }) as any) : [];
  const t = territoryFor(chain, ts);
  const countryCode = t?.countryCode ?? (typeof r.countryCode === "string" && /^[A-Z]{2}$/.test(r.countryCode) ? r.countryCode : null) ?? chain.find((k) => k.startsWith("country:"))?.slice(8) ?? "ZM";
  const schedAny = await currentSchedule(countryCode, nowMs);
  const sched0 = t ? schedAny : null;
  // Real Estate: the partner's share of the sale commission was locked on the transaction (no cost deduction: it is net commission).
  const sched = sched0 && r.source === "property_sales"
    ? { ...sched0, ratesPct: { ...sched0.ratesPct, property: Math.max(0, Math.min(100, Number(r.partnerSharePct ?? 0))) }, deductibleCostPct: 0 } : sched0;
  const streams = revenueStreams(r, !!where?.isRestaurant);
  const total = Object.values(streams).reduce((a, v) => a + Math.max(0, v ?? 0), 0);
  const op = t ? await operatorOf(t.id, nowMs) : null;
  const parent = t?.parentTerritoryId ? await operatorOf(t.parentTerritoryId, nowMs) : null;
  const territoryLines = t && sched && op ? commissionLines(streams, sched, op, parent) : [];
  // Referral basis (partner onboarding): the partner each paying customer is linked to; one partner share per line.
  const parties = await partiesOf(r, where);
  const customerUids = [...new Set(Object.values(parties).filter((u): u is string => !!u))];
  const { programme, referralContext } = await import("./partnerOnboarding");
  const prog = await programme(countryCode);
  let referral: ReferralLine[] = [];
  if (prog.commissionEnabled && schedAny && customerUids.length) {
    const ctx = await referralContext(customerUids, nowMs);
    referral = referralLines({ source: r.source, streams, parties, countryCode, schedule: schedAny, links: ctx.links, partners: ctx.partners, atMs: nowMs, propertySharePct: r.partnerSharePct ?? null });
  }
  let lines = applyPrecedence(territoryLines, referral, schedAny?.territoryShareWhenReferredPct ?? 0);
  if (["service_commission", "vehicle_sales", "rental_commission"].includes(r.source)) { // shares never exceed the automotive commission
    const { growthConfig } = await import("../growth/store");
    const max = amount * (100 - Math.max(0, Math.min(100, (await growthConfig()).allocationCapPct))) / 100;
    const capped = capShares([...lines, ...referral], max);
    lines = capped.filter((l) => l.kind !== "referral") as typeof lines; referral = capped.filter((l) => l.kind === "referral") as ReferralLine[];
  }
  const qualifying = sched ? Math.floor(total * (100 - sched.deductibleCostPct) / 100) : total;
  const holdUntil = nowMs + (sched?.holdDays ?? 14) * DAY;
  const disputed = where ? await sourceState(where.sourceKind, where.sourceId) === "disputed" : false;
  return db.runTransaction(async (tx) => {
    const ev = await tx.get(EVENTS().doc(revenueId));
    if (ev.exists) return "duplicate";
    tx.create(EVENTS().doc(revenueId), { revenueId, source: r.source ?? null, sourceKind: where?.sourceKind ?? null, sourceId: where?.sourceId ?? null, amountNgwee: amount,
      streams, qualifyingNgwee: qualifying, territoryId: t?.id ?? null, countryCode, chain, operatorOrgId: op?.orgId ?? null, operatorHasAccess: !!op?.hasAccess,
      parentTerritoryId: t?.parentTerritoryId ?? null, scheduleId: sched?.id ?? null, lines: lines.length + referral.length, operatorStreams: op?.streams ?? null,
      customerUids, referralOrgIds: [...new Set(referral.map((l) => l.orgId))],
      notSubscribedStreams: op?.orgId && op.hasAccess ? (Object.keys(streams) as Stream[]).filter((k) => Number(streams[k]) > 0 && !coversStream(op, k)) : [],
      reason: !where?.point ? "no_location" : !t ? "no_territory" : !sched ? "no_schedule" : !op?.orgId ? "platform_managed" : !op.hasAccess ? `no_access`
        : (Object.keys(streams) as Stream[]).some((k) => Number(streams[k]) > 0 && coversStream(op, k)) ? "ok" : "component_not_subscribed", atMs: nowMs });
    for (const l of lines) {
      const status = disputed ? "held" : "pending";
      tx.create(COMM().doc(`${revenueId}_${l.kind === "territory" ? "t" : "o"}_${l.stream}`), { ...l, revenueId, sourceKind: where!.sourceKind, sourceId: where!.sourceId,
        scheduleId: sched!.id, countryCode, status, reversedNgwee: 0, availableAtMs: holdUntil, createdAtMs: nowMs, history: [{ status, atMs: nowMs, by: "system" }] });
      earn(tx, l.orgId, { accrued: l.amountNgwee, [status]: l.amountNgwee }, { countryCode });
    }
    for (const l of referral) {
      const status = disputed ? "held" : "pending";
      tx.create(COMM().doc(`${revenueId}_r_${l.stream}`), { ...l, revenueId, sourceKind: where!.sourceKind, sourceId: where!.sourceId, scheduleId: schedAny!.id, countryCode, status,
        reversedNgwee: 0, availableAtMs: nowMs + (schedAny?.holdDays ?? 14) * DAY, createdAtMs: nowMs, history: [{ status, atMs: nowMs, by: "system" }] });
      earn(tx, l.orgId, { accrued: l.amountNgwee, [status]: l.amountNgwee }, { countryCode });
    }
    return lines.length + referral.length ? "earned" : "stamped";
  });
}

/* ------------------------------------------------------------------ reversals, holds, approvals */

const SOURCE_COLL: Record<string, string> = { trip: "trips", carpool: "carpoolSeats", vehicle: "vehicleOrders" };
/** The customers on a revenue record, by the role that pays each stream (modules.payerOf). */
export async function partiesOf(r: Record<string, any>, where: { sourceKind: string; sourceId: string } | null): Promise<Partial<Record<PayerRole, string | null>>> {
  if (!where) return {};
  const get = async (path: string) => (await db.doc(path).get()).data() ?? {};
  switch (where.sourceKind) {
    case "order": { const o = await get(`orders/${where.sourceId}`); return { buyer: o.buyerUid ?? null, seller: o.sellerUid ?? null, rider: o.riderUid ?? null }; }
    case "parcel": { const p = await get(`parcels/${where.sourceId}`); return { sender: p.senderUid ?? null, rider: p.riderUid ?? null }; }
    case "trip": { const t = await get(`trips/${where.sourceId}`); return { passenger: t.passengerUid ?? null, driver: t.riderUid ?? null }; }
    case "carpool": { const c = await get(`carpoolSeats/${where.sourceId}`); return { passenger: c.passengerUid ?? null, driver: c.driverUid ?? null }; }
    case "vehicle": { const v = await get(`vehicleOrders/${where.sourceId}`); return { buyer: v.buyerUid ?? null, seller: v.dealerUid ?? null }; }
    case "property": { const t = await get(`propertyTxns/${where.sourceId}`); return { buyer: t.buyerUid ?? null, seller: t.sellerUid ?? null }; }
    case "promotion": { const p = await get(`promotions/${where.sourceId}`); return { seller: r.sellerUid ?? p.sellerUid ?? null }; }
    case "service": { const j = await get(`svcJobs/${where.sourceId}`); return { buyer: j.customerUid ?? null, seller: j.providerUid ?? null }; }
    case "rental": { const x = await get(`rentals/${where.sourceId}`); return { buyer: x.customerUid ?? null, seller: x.operatorUid ?? r.operatorUid ?? null }; }
    case "hire_vehicle": { const v = await get(`fleetVehicles/${where.sourceId}`); return { seller: r.ownerUid ?? v.ownerUid ?? v.operatorUid ?? null }; }
    default: return {};
  }
}

async function sourceState(kind: string, id: string): Promise<"settled" | "disputed" | "reversed" | "open"> {
  if (SOURCE_COLL[kind]) {
    const st = String((await db.doc(`${SOURCE_COLL[kind]}/${id}`).get()).get("status") ?? "");
    return st === "DISPUTED" ? "disputed" : ["REFUNDED", "CANCELLED"].includes(st) ? "reversed" : "settled";
  }
  if (kind === "service") return String((await db.doc(`svcJobs/${id}`).get()).get("state") ?? "") === "DISPUTED" ? "disputed" : "settled";
  if (kind === "rental") return String((await db.doc(`rentals/${id}`).get()).get("state") ?? "") === "DISPUTED" ? "disputed" : "settled";
  if (kind === "property") {
    const s = String((await db.doc(`propertyTxns/${id}`).get()).get("status") ?? "");
    return s === "DISPUTED" ? "disputed" : ["REFUNDED", "CANCELLED"].includes(s) ? "reversed" : ["SETTLED", "PARTLY_REFUNDED"].includes(s) ? "settled" : "open";
  }
  if (kind === "promotion") { const p = (await db.doc(`promotions/${id}`).get()).data(); return !p ? "open" : ["REFUNDED", "CANCELLED"].includes(String(p.status)) ? "reversed" : "settled"; }
  const d = (await db.doc(`${kind === "parcel" ? "parcels" : "orders"}/${id}`).get()).data();
  const s = String(kind === "parcel" ? d?.status : d?.state);
  return s === "DISPUTED" ? "disputed" : ["REFUNDED", "CANCELLED"].includes(s) ? "reversed" : s === "COMPLETED" ? "settled" : "open";
}

/** Reverse a share (0–1) of every commission line earned from a source. Several partial reversals never exceed 100%. */
export async function reverseSource(sourceId: string, fraction: number, reason: string, refId: string, nowMs = Date.now()) {
  const lines = (await COMM().where("sourceId", "==", sourceId).get()).docs.filter((d) => d.get("kind") !== "reversal");
  let reversed = 0;
  for (const d of lines) {
    const revRef = COMM().doc(`${refId}_rev_${d.id}`);
    reversed += await db.runTransaction(async (tx) => {
      const [cur, done] = await Promise.all([tx.get(d.ref), tx.get(revRef)]);
      if (done.exists || !cur.exists) return 0;
      const c = cur.data()!;
      const amt = reversalAmount(c.amountNgwee, c.reversedNgwee ?? 0, fraction);
      if (amt <= 0) return 0;
      const fully = (c.reversedNgwee ?? 0) + amt >= c.amountNgwee;
      // Paid lines are clawed back from future earnings (withdrawable can go below zero); others leave their bucket.
      const from: Bucket = bucketOf(c.status) ?? "withdrawable";
      const status = fully ? (c.status === "paid" ? "paid" : "reversed") : c.status;
      tx.create(revRef, { kind: "reversal", reverses: d.id, orgId: c.orgId, territoryId: c.territoryId, stream: c.stream, sourceKind: c.sourceKind, sourceId, revenueId: refId,
        amountNgwee: -amt, fraction, reason, countryCode: c.countryCode ?? null, status: "applied", createdAtMs: nowMs });
      tx.update(d.ref, { reversedNgwee: FieldValue.increment(amt), status, history: FieldValue.arrayUnion({ status, atMs: nowMs, by: "system", reason, reversedNgwee: amt }) });
      earn(tx, c.orgId, { [from]: -amt, reversed: amt });
      return amt;
    });
  }
  return reversed;
}

/** Reverse one commission line in full (an attribution corrected for fraud). Never touches a line already paid. */
export async function reverseLine(lineId: string, reason: string, nowMs = Date.now()) {
  const ref = COMM().doc(lineId), revRef = COMM().doc(`corr_rev_${lineId}`);
  return db.runTransaction(async (tx) => {
    const [cur, done] = await Promise.all([tx.get(ref), tx.get(revRef)]);
    const c = cur.data();
    if (!c || done.exists || !["pending", "held"].includes(c.status)) return 0;
    const amt = c.amountNgwee - (c.reversedNgwee ?? 0);
    if (amt <= 0) return 0;
    tx.create(revRef, { kind: "reversal", reverses: lineId, orgId: c.orgId, territoryId: c.territoryId ?? null, stream: c.stream, sourceKind: c.sourceKind, sourceId: c.sourceId, revenueId: c.revenueId,
      amountNgwee: -amt, fraction: 1, reason, countryCode: c.countryCode ?? null, status: "applied", createdAtMs: nowMs });
    tx.update(ref, { reversedNgwee: c.amountNgwee, status: "reversed", history: FieldValue.arrayUnion({ status: "reversed", atMs: nowMs, by: "system", reason }) });
    earn(tx, c.orgId, { [bucketOf(c.status)!]: -amt, reversed: amt });
    return amt;
  });
}

/** A negative platformRevenue record (promotion refund): reverse the refunded share of what that source earned. */
async function reverseFromRefund(revenueId: string, r: Record<string, any>, amount: number, nowMs: number) {
  const sourceId = r.promoId ? String(r.promoId) : r.orderId ? String(r.orderId) : null;
  if (!sourceId) return "ignored";
  const earned = (await EVENTS().where("sourceId", "==", sourceId).get()).docs.filter((d) => Number(d.get("amountNgwee")) > 0);
  const total = earned.reduce((a, d) => a + Number(d.get("amountNgwee")), 0);
  const created = await db.runTransaction(async (tx) => {
    const ev = await tx.get(EVENTS().doc(revenueId));
    if (ev.exists) return false;
    tx.create(EVENTS().doc(revenueId), { revenueId, source: r.source ?? null, sourceKind: r.promoId ? "promotion" : null, sourceId, amountNgwee: amount, streams: {}, qualifyingNgwee: 0,
      territoryId: earned[0]?.get("territoryId") ?? null, reason: "refund", atMs: nowMs });
    return true;
  });
  if (!created) return "duplicate";
  if (!total) return "stamped";
  await reverseSource(sourceId, Math.abs(amount) / total, "Refund", revenueId, nowMs);
  return "reversed";
}

async function setHold(sourceId: string, hold: boolean, reason: string, nowMs = Date.now()) {
  const lines = (await COMM().where("sourceId", "==", sourceId).get()).docs.filter((d) => d.get("kind") !== "reversal" && d.get("status") === (hold ? "pending" : "held"));
  for (const d of lines) await db.runTransaction(async (tx) => {
    const c = (await tx.get(d.ref)).data()!;
    if (c.status !== (hold ? "pending" : "held")) return;
    const left = c.amountNgwee - (c.reversedNgwee ?? 0);
    const status = hold ? "held" : "pending";
    tx.update(d.ref, { status, history: FieldValue.arrayUnion({ status, atMs: nowMs, by: "system", reason }) });
    earn(tx, c.orgId, hold ? { pending: -left, held: left } : { held: -left, pending: left });
  });
  return lines.length;
}

/** Pending lines past their hold period become withdrawable, unless the source has since been disputed or reversed. */
export async function runCommissionApprovals(nowMs = Date.now(), limit = 400) {
  const due = await COMM().where("status", "==", "pending").where("availableAtMs", "<=", nowMs).limit(limit).get();
  let approved = 0, held = 0;
  for (const d of due.docs) {
    const st = await sourceState(d.get("sourceKind"), d.get("sourceId"));
    if (st === "disputed") { held += await setHold(d.get("sourceId"), true, "Dispute open at approval", nowMs); continue; }
    if (st === "reversed") { await reverseSource(d.get("sourceId"), 1, "Source refunded or cancelled", `appr_${d.get("sourceId")}`, nowMs); continue; }
    await db.runTransaction(async (tx) => {
      const c = (await tx.get(d.ref)).data()!;
      if (c.status !== "pending") return;
      const left = c.amountNgwee - (c.reversedNgwee ?? 0);
      tx.update(d.ref, { status: "approved", approvedAtMs: nowMs, history: FieldValue.arrayUnion({ status: "approved", atMs: nowMs, by: "system" }) });
      earn(tx, c.orgId, { pending: -left, withdrawable: left });
      approved++;
    });
  }
  return { checked: due.size, approved, held };
}

export const onFranchiseRevenue = onDocumentCreated({ document: "platformRevenue/{id}", database: DB_ID, timeoutSeconds: 120 }, async (e) => {
  const r = e.data?.data();
  if (!r) return;
  try { await processRevenue(e.params.id, r); } catch (err) { logger.error("franchise revenue", e.params.id, err); throw err; }
});

export async function franchiseStatusChange(kind: "order" | "parcel", id: string, b: string | undefined, a: string | undefined) {
  if (!a || a === b) return;
  if (a === "DISPUTED") await setHold(id, true, "Dispute opened");
  else if (a === "COMPLETED" && b === "DISPUTED") await setHold(id, false, "Dispute closed");
  else if (a === "REFUNDED" || a === "CANCELLED") await reverseSource(id, 1, kind === "order" ? `The order was ${a.toLowerCase()}` : "The parcel was cancelled", `${kind}_${a.toLowerCase()}_${id}`);
}
export const onFranchiseOrder = onDocumentWritten({ document: "orders/{id}", database: DB_ID, timeoutSeconds: 120 }, async (e) => {
  await franchiseStatusChange("order", e.params.id, e.data?.before.data()?.state, e.data?.after.data()?.state);
});
export const onFranchiseParcel = onDocumentWritten({ document: "parcels/{id}", database: DB_ID, timeoutSeconds: 120 }, async (e) => {
  await franchiseStatusChange("parcel", e.params.id, e.data?.before.data()?.status, e.data?.after.data()?.status);
});

export const scheduled_franchiseCommissions = onSchedule({ schedule: "55 6 * * *", timeZone: "Africa/Lusaka", timeoutSeconds: 540 }, async () => {
  logger.info("franchise commissions", await runCommissionApprovals());
});

/* ------------------------------------------------------------------ partner: earnings, statements, payouts */

async function member(req: CallableRequest, perm: Parameters<typeof can>[1]) {
  const { requirePartnerMember } = await import("./partners");
  // Spec §6.5/§6.8: an exited partner keeps its own statements and can still be paid commission it legitimately earned.
  return requirePartnerMember(req, req.data?.orgId, perm, { allowExited: true });
}

const earningsView = (e: Record<string, any> | undefined) => ({
  accruedNgwee: e?.accruedNgwee ?? 0, pendingNgwee: e?.pendingNgwee ?? 0, heldNgwee: e?.heldNgwee ?? 0, withdrawableNgwee: e?.withdrawableNgwee ?? 0,
  requestedNgwee: e?.requestedNgwee ?? 0, paidNgwee: e?.paidNgwee ?? 0, reversedNgwee: e?.reversedNgwee ?? 0,
});

export const partner_earnings = onCall(async (req) => {
  const m = await member(req, "view_earnings");
  const [e, lines, pays] = await Promise.all([EARN(m.orgId).get(), COMM().where("orgId", "==", m.orgId).orderBy("createdAtMs", "desc").limit(100).get(),
    PAYOUTS().where("orgId", "==", m.orgId).orderBy("requestedAtMs", "desc").limit(30).get()]);
  const cc = String(m.org.countryCode ?? "ZM");
  const sched = await currentSchedule(cc);
  const { shareSummary } = await import("./partnerManage");
  const since = Date.now() - 30 * 86_400_000;
  const recent = await COMM().where("orgId", "==", m.orgId).where("createdAtMs", ">=", since).get();
  return { earnings: earningsView(e.data()), schedule: sched, share30d: shareSummary(recent.docs.map((d) => d.data())), lines: lines.docs.map((d) => ({ id: d.id, ...d.data(), history: undefined })),
    payouts: pays.docs.map((d) => ({ id: d.id, ...d.data() })), payoutWallet: m.org.payoutMsisdn ?? null };
});

/** Monthly statement (spec §5): lines, reversals, payouts and closing balances. CSV for roles with export. */
export const partner_statement = onCall(async (req) => {
  const m = await member(req, "view_earnings");
  const month = str(req.data?.month, 7);
  if (!/^\d{4}-\d{2}$/.test(month)) throw new HttpsError("invalid-argument", "Choose a month (YYYY-MM).");
  return statement(m.orgId, m.org, month, req.data?.format === "csv" ? (can(m.role, "export") ? "csv" : "denied") : "json");
});

export async function statement(orgId: string, org: Record<string, any>, month: string, format: "csv" | "json" | "denied") {
  if (format === "denied") throw new HttpsError("permission-denied", "Your role can't export statements.");
  const from = Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)) - 1, 1), to = Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 1);
  const [lines, pays] = await Promise.all([COMM().where("orgId", "==", orgId).where("createdAtMs", ">=", from).where("createdAtMs", "<", to).get(),
    PAYOUTS().where("orgId", "==", orgId).get()]);
  const rows = lines.docs.map((d) => d.data()).sort((a, b) => a.createdAtMs - b.createdAtMs);
  const earned = rows.filter((r) => r.kind !== "reversal").reduce((a, r) => a + r.amountNgwee, 0);
  const reversed = rows.filter((r) => r.kind === "reversal").reduce((a, r) => a - r.amountNgwee, 0);
  const paidRows = pays.docs.map((d) => ({ id: d.id, ...d.data() }) as any).filter((p) => p.status === "PAID" && p.paidAtMs >= from && p.paidAtMs < to);
  const byStream: Record<string, number> = {};
  for (const r of rows) byStream[r.stream] = (byStream[r.stream] ?? 0) + r.amountNgwee;
  const summary = { month, org: org.legalName ?? org.name, earnedNgwee: earned, reversedNgwee: reversed, netNgwee: earned - reversed,
    paidNgwee: paidRows.reduce((a, p) => a + p.amountNgwee, 0), withholdingNgwee: paidRows.reduce((a, p) => a + (p.withholdingNgwee ?? 0), 0), byStream,
    share: (await import("./partnerManage")).shareSummary(rows) };
  if (format === "csv") {
    const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const head = ["date", "type", "stream", "territory", "source", "qualifying_ngwee", "rate_pct", "amount_ngwee", "status"];
    const body = rows.map((r) => [new Date(r.createdAtMs).toISOString().slice(0, 10), r.kind, r.stream, r.territoryId, `${r.sourceKind}:${r.sourceId}`, r.qualifyingNgwee ?? "", r.ratePct ?? "", r.amountNgwee, r.status].map(esc).join(","));
    const payLines = paidRows.map((p) => [new Date(p.paidAtMs).toISOString().slice(0, 10), "payout", "", "", p.id, "", "", -p.amountNgwee, p.status].map(esc).join(","));
    return { summary, csv: [head.join(","), ...body, ...payLines].join("\n") };
  }
  return { summary, lines: rows.map((r) => ({ ...r, history: undefined })), payouts: paidRows };
}

/**
 * Request a payout of withdrawable earnings to the organisation's registered payout wallet (set by SeloNaChipa at
 * activation; the partner can't redirect money in the request). One open request at a time.
 */
export const partner_payoutRequest = onCall(async (req) => {
  const m = await member(req, "request_payout");
  const cc = String(m.org.countryCode ?? "ZM");
  const sched = (await currentSchedule(cc)) ?? { ...DEFAULT_SCHEDULE, id: "default", effectiveFromMs: 0 };
  const wallet = m.org.payoutMsisdn as string | undefined;
  if (!wallet) throw new HttpsError("failed-precondition", "No payout wallet is registered for your organisation. Contact SeloNaChipa support.");
  const ref = PAYOUTS().doc();
  const r = await db.runTransaction(async (tx) => {
    const [e, open] = await Promise.all([tx.get(EARN(m.orgId)), tx.get(PAYOUTS().where("orgId", "==", m.orgId).where("status", "in", ["REQUESTED", "APPROVED", "PROCESSING"]).limit(1))]);
    if (!open.empty) throw new HttpsError("failed-precondition", "You already have a payout in progress.");
    const avail = Number(e.get("withdrawableNgwee") ?? 0);
    const amount = req.data?.amountNgwee == null ? avail : Math.round(Number(req.data.amountNgwee));
    if (!(amount > 0) || amount > avail) throw new HttpsError("failed-precondition", `You can withdraw up to K${(Math.max(0, avail) / 100).toFixed(2)}.`);
    if (amount < sched.minPayoutNgwee) throw new HttpsError("failed-precondition", `The minimum payout is K${(sched.minPayoutNgwee / 100).toFixed(2)}.`);
    const withholding = Math.floor(amount * sched.withholdingTaxPct / 100);
    tx.create(ref, { orgId: m.orgId, countryCode: cc, amountNgwee: amount, withholdingNgwee: withholding, netNgwee: amount - withholding, withholdingTaxPct: sched.withholdingTaxPct,
      wallet, status: "REQUESTED", requestedBy: m.uid, requestedAtMs: Date.now(), attempts: 0, history: [{ status: "REQUESTED", atMs: Date.now(), by: m.uid }] });
    earn(tx, m.orgId, { withdrawable: -amount, requested: amount });
    return { amount, withholding };
  });
  return { id: ref.id, amountNgwee: r.amount, withholdingNgwee: r.withholding, netNgwee: r.amount - r.withholding };
});

/* ------------------------------------------------------------------ finance: payouts */

async function startDisbursement(id: string, by: string) {
  const ref = PAYOUTS().doc(id);
  const p: Record<string, any> = await db.runTransaction(async (tx) => {
    const cur = (await tx.get(ref)).data();
    if (!cur || cur.status !== "APPROVED") throw new HttpsError("failed-precondition", "Only an approved payout can be sent.");
    const n = Number(cur.attempts ?? 0) + 1;
    const reference = `SELO-FPO-${id}-${n}`;
    tx.update(ref, { status: "PROCESSING", attempts: n, reference, history: FieldValue.arrayUnion({ status: "PROCESSING", atMs: Date.now(), by, reference }) });
    return { ...(cur as Record<string, any>), reference };
  });
  const r = await lipila.disburse(p.reference, p.netNgwee, p.wallet, "SeloNaChipa Territory Partner commission").catch((e) => ({ ok: false, message: String(e) }) as any);
  if (!r.ok) {
    await ref.update({ status: "APPROVED", lastError: String(r.message ?? "Disbursement did not start").slice(0, 200), history: FieldValue.arrayUnion({ status: "APPROVED", atMs: Date.now(), by: "system", reason: "Disbursement did not start" }) });
    return { ok: false, reference: p.reference };
  }
  return { ok: true, reference: p.reference };
}

/** Finance approves (and sends) or rejects a payout. Large payouts need a Super Admin. Rejected money returns to withdrawable. */
export const admin_payout_decide = onCall({ secrets: [...SMS_SECRETS, LIPILA_API_KEY] }, async (req) => {
  const a = await requireScopedAdmin(req, "finance");
  if (a.scope !== null) throw new HttpsError("permission-denied", "Area-limited admins can't decide payouts.");
  const id = str(req.data?.id, 60), approve = req.data?.approve === true, reason = str(req.data?.reason, 300);
  const ref = PAYOUTS().doc(id);
  const before = (await ref.get()).data();
  if (!before) throw new HttpsError("not-found", "Payout not found.");
  if (approve && before.amountNgwee > LARGE_PAYOUT_NGWEE && a.role !== "super_admin") throw new HttpsError("permission-denied", "Payouts above K50,000 need a Super Admin.");
  if (!approve && reason.length < 5) throw new HttpsError("invalid-argument", "Give a reason for rejecting.");
  if (approve && before.status === "APPROVED") { /* retry a send that did not start */ }
  else await db.runTransaction(async (tx) => {
    const p = (await tx.get(ref)).data()!;
    if (p.status !== "REQUESTED") throw new HttpsError("failed-precondition", `This payout is ${p.status.toLowerCase()}.`);
    const status = approve ? "APPROVED" : "REJECTED";
    tx.update(ref, { status, decidedBy: a.email, decidedAtMs: Date.now(), reason: reason || null, history: FieldValue.arrayUnion({ status, atMs: Date.now(), by: a.email, reason }) });
    if (!approve) earn(tx, p.orgId, { requested: -p.amountNgwee, withdrawable: p.amountNgwee });
  });
  await audit(a, approve ? "franchise.payout_approve" : "franchise.payout_reject", ref.path, { status: before.status }, { approve, reason }, ip(req));
  if (!approve) { await notifyOrg(before.orgId, "Payout not approved", `Your payout request was not approved: ${reason}`); return { status: "REJECTED" }; }
  const s = await startDisbursement(id, a.email);
  if (!s.ok) throw new HttpsError("unavailable", "Approved, but the mobile money transfer didn't start. Try sending again.");
  return { status: "PROCESSING", reference: s.reference };
});

/** Lipila callback (routed from processLipilaEvent for SELO-FPO-). Idempotent per reference. */
export async function onPartnerPayout(reference: string, ok: boolean, nowMs = Date.now()) {
  const m = /^SELO-FPO-([^-]+)-(\d+)$/.exec(reference);
  if (!m) return "ignored";
  const ref = PAYOUTS().doc(m[1]);
  const res = await db.runTransaction(async (tx) => {
    const p = (await tx.get(ref)).data();
    if (!p || p.reference !== reference || p.status !== "PROCESSING") return "duplicate";
    if (ok) {
      tx.update(ref, { status: "PAID", paidAtMs: nowMs, history: FieldValue.arrayUnion({ status: "PAID", atMs: nowMs, by: "lipila", reference }) });
      earn(tx, p.orgId, { requested: -p.amountNgwee, paid: p.amountNgwee });
      return "paid";
    }
    // A failed transfer goes back to APPROVED so finance can resend; the money stays reserved for this payout.
    tx.update(ref, { status: "APPROVED", lastError: "Transfer failed", history: FieldValue.arrayUnion({ status: "APPROVED", atMs: nowMs, by: "lipila", reason: "Transfer failed", reference }) });
    return "failed";
  });
  if (res === "paid") { const p = (await ref.get()).data()!; await notifyOrg(p.orgId, "Commission paid", `K${(p.netNgwee / 100).toFixed(2)} has been sent to your mobile money wallet.`); }
  return res;
}

export async function notifyOrg(orgId: string, title: string, body: string) {
  const ms = await db.collection("orgMembers").where("orgId", "==", orgId).where("role", "in", ["owner", "finance"]).get();
  await Promise.all(ms.docs.filter((d) => d.get("status") === "active").map((d) => notify(d.get("uid"), title, body, "FRANCHISE").catch(() => null)));
}

/** Super Admin registers or changes a partner's payout wallet (never the partner itself). */
export const admin_partnerPayoutWallet_set = onCall(async (req) => {
  const a = await requireScopedAdmin(req, "super_admin" as any);
  const orgId = str(req.data?.orgId, 80), wallet = normaliseMsisdn(req.data?.msisdn), reason = str(req.data?.reason, 300);
  if (!wallet) throw new HttpsError("invalid-argument", "Enter a valid mobile money number.");
  if (reason.length < 5) throw new HttpsError("invalid-argument", "Give a reason (for example, verified with the owner by phone).");
  const ref = db.doc(`orgs/${orgId}`);
  const o = (await ref.get()).data();
  if (!o || o.kind !== PARTNER_KIND) throw new HttpsError("not-found", "Partner organisation not found.");
  await ref.update({ payoutMsisdn: wallet, payoutWalletSetBy: a.email, payoutWalletSetAtMs: Date.now() });
  await audit(a, "franchise.payout_wallet", ref.path, { payoutMsisdn: o.payoutMsisdn ?? null }, { payoutMsisdn: wallet, reason }, ip(req));
  await notifyOrg(orgId, "Payout wallet changed", `Your commission payout wallet was changed to a number ending ${wallet.slice(-3)}. Contact SeloNaChipa if you did not ask for this.`);
  return { ok: true };
});

export const admin_payouts = onCall(async (req) => {
  const a = await requireScopedAdmin(req, "finance", "analyst");
  if (a.scope !== null) throw new HttpsError("permission-denied", "Payouts are global.");
  const status = str(req.data?.status, 20);
  const q = status ? PAYOUTS().where("status", "==", status) : PAYOUTS().orderBy("requestedAtMs", "desc");
  const ps = await q.limit(200).get();
  const orgs = new Map<string, string>();
  for (const id of new Set(ps.docs.map((d) => d.get("orgId") as string))) orgs.set(id, (await db.doc(`orgs/${id}`).get()).get("name") ?? id);
  return { payouts: ps.docs.map((d) => ({ id: d.id, ...d.data(), orgName: orgs.get(d.get("orgId")) })), largePayoutNgwee: LARGE_PAYOUT_NGWEE };
});

/* ------------------------------------------------------------------ finance: overview, partner detail, reconciliation */

export const admin_commissionOverview = onCall(async (req) => {
  const a = await requireScopedAdmin(req, "finance", "analyst", "operations");
  if (a.scope !== null) throw new HttpsError("permission-denied", "Commission totals are global.");
  const [es, open] = await Promise.all([db.collection("partnerEarnings").get(), PAYOUTS().where("status", "in", ["REQUESTED", "APPROVED", "PROCESSING"]).get()]);
  const partners: any[] = [];
  for (const d of es.docs) partners.push({ orgId: d.id, name: (await db.doc(`orgs/${d.id}`).get()).get("name") ?? d.id, ...earningsView(d.data()) });
  const sum = (k: keyof ReturnType<typeof earningsView>) => partners.reduce((t, p) => t + Number(p[k] ?? 0), 0);
  return { totals: { accruedNgwee: sum("accruedNgwee"), pendingNgwee: sum("pendingNgwee"), heldNgwee: sum("heldNgwee"), withdrawableNgwee: sum("withdrawableNgwee"),
    requestedNgwee: sum("requestedNgwee"), paidNgwee: sum("paidNgwee"), reversedNgwee: sum("reversedNgwee") }, partners, openPayouts: open.size };
});

export const admin_partnerEarnings = onCall(async (req) => {
  const a = await requireScopedAdmin(req, "finance", "analyst", "operations");
  if (a.scope !== null) throw new HttpsError("permission-denied", "Commission detail is global.");
  const orgId = str(req.data?.orgId, 80);
  const [e, lines] = await Promise.all([EARN(orgId).get(), COMM().where("orgId", "==", orgId).orderBy("createdAtMs", "desc").limit(200).get()]);
  return { earnings: earningsView(e.data()), lines: lines.docs.map((d) => ({ id: d.id, ...d.data() })) };
});

export const admin_partnerStatement = onCall(async (req) => {
  const a = await requireScopedAdmin(req, "finance", "analyst");
  if (a.scope !== null) throw new HttpsError("permission-denied", "Statements are global.");
  const orgId = str(req.data?.orgId, 80), month = str(req.data?.month, 7);
  if (!/^\d{4}-\d{2}$/.test(month)) throw new HttpsError("invalid-argument", "Choose a month (YYYY-MM).");
  const org = (await db.doc(`orgs/${orgId}`).get()).data();
  if (!org) throw new HttpsError("not-found", "Partner organisation not found.");
  return statement(orgId, org, month, req.data?.format === "csv" ? "csv" : "json");
});

/**
 * Rebuild every partner's buckets from the commission lines and payouts and compare with partnerEarnings.
 * Uses only commission records, never franchiseLedger (subscription money) — the two ledgers stay independent.
 */
export async function reconcileCommissions() {
  const [lines, pays, es] = await Promise.all([COMM().get(), PAYOUTS().get(), db.collection("partnerEarnings").get()]);
  const want = new Map<string, Record<string, number>>();
  const add = (org: string, k: string, v: number) => { const w = want.get(org) ?? {}; w[k] = (w[k] ?? 0) + v; want.set(org, w); };
  for (const d of lines.docs) {
    const c = d.data();
    if (c.kind === "reversal") continue;
    const left = c.amountNgwee - (c.reversedNgwee ?? 0);
    add(c.orgId, "accruedNgwee", c.amountNgwee);
    add(c.orgId, "reversedNgwee", c.reversedNgwee ?? 0);
    const b = bucketOf(c.status);
    if (b) add(c.orgId, `${b}Ngwee`, left);
    else if (c.status === "paid") add(c.orgId, "withdrawableNgwee", -(c.reversedNgwee ?? 0));
  }
  for (const d of pays.docs) {
    const p = d.data();
    if (["REQUESTED", "APPROVED", "PROCESSING"].includes(p.status)) { add(p.orgId, "requestedNgwee", p.amountNgwee); add(p.orgId, "withdrawableNgwee", -p.amountNgwee); }
    if (p.status === "PAID") { add(p.orgId, "paidNgwee", p.amountNgwee); add(p.orgId, "withdrawableNgwee", -p.amountNgwee); }
  }
  const keys = ["accruedNgwee", "pendingNgwee", "heldNgwee", "withdrawableNgwee", "requestedNgwee", "paidNgwee", "reversedNgwee"];
  const mismatches: { orgId: string; field: string; expected: number; recorded: number }[] = [];
  const orgs = new Set([...want.keys(), ...es.docs.map((d) => d.id)]);
  for (const org of orgs) {
    const rec = es.docs.find((d) => d.id === org)?.data() ?? {};
    for (const k of keys) {
      const exp = Math.round(want.get(org)?.[k] ?? 0), got = Math.round(Number(rec[k] ?? 0));
      if (exp !== got) mismatches.push({ orgId: org, field: k, expected: exp, recorded: got });
    }
  }
  return { partners: orgs.size, lines: lines.size, payouts: pays.size, mismatches, ok: mismatches.length === 0 };
}

export const admin_commissionReconcile = onCall(async (req) => {
  const a = await requireScopedAdmin(req, "finance");
  if (a.scope !== null) throw new HttpsError("permission-denied", "Reconciliation is global.");
  return reconcileCommissions();
});
