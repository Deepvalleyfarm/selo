/**
 * Mobility: operator types, independent per-service approvals, the vehicle permission matrix, parcel load limits and
 * driver reliability, on the existing rider accounts, KYC documents and dispatch (see mobility/model.ts and
 * docs/MOBILITY_AUDIT.md). Country rules live in config/mobility (Super Admin, audited).
 */
import * as Md from "../trips/modes";
import { FieldValue } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { logger } from "firebase-functions/v2";
import { onCall } from "../activity";
import { db } from "../config";
import { audit, notify, requireAdmin, requireUser, str } from "../util";
import {
  APPROVAL_STATES, AUTHORISABLE_PASSENGER_VEHICLES, DEFAULT_PASSENGER_VEHICLES, DEFAULT_REQUESTED, DOCS, DOC_FILES, DOC_LABEL, OPERATOR_LABEL, OPERATOR_TYPES,
  SERVICES, SERVICE_LABEL, TYPE_SERVICES, addReliability, approvalOf, approvalProblems, approvalsOf, cleanOperator, licenceClassesFor,
  mergeMobility, nextExpiry, operatorTypeOf, passengerVehiclesFor, reliabilityScore, requestServices, requirementsFor, serviceProblem,
  type Approval, type MobilityConfig, type ReliabilityEvent, type Service,
} from "./model";

export const MOBILITY_REF = "config/mobility";
let cache: { at: number; c: MobilityConfig } | null = null;
export async function loadMobility(force = false): Promise<MobilityConfig> {
  if (!force && cache && Date.now() - cache.at < 30_000) return cache.c;
  const c = mergeMobility((await db.doc(MOBILITY_REF).get()).data());
  cache = { at: Date.now(), c };
  return c;
}
export const _clearMobilityCache = () => { cache = null; };

const isService = (v: unknown): v is Service => (SERVICES as readonly string[]).includes(String(v));

/** Earliest recorded expiry (ms) for the reminder query. */
const expiryMs = (o: any) => [o?.licenceExpiryMs, o?.insuranceExpiryMs, o?.roadworthyExpiryMs].filter((x) => Number.isFinite(x) && x > 0).sort((a, b) => a - b)[0] ?? null;

/** Fields written at rider sign-up (auth.ts): operator type, requested services as PENDING, declared operator details for review. */
export function operatorSignup(profile: Record<string, any>, vehicle: string | null, nowMs: number) {
  const type = operatorTypeOf(vehicle);
  if (!type) return {};
  const asked = Array.isArray(profile.requestedServices) ? profile.requestedServices.filter(isService)
    : Object.entries(profile.services ?? {}).filter(([, on]) => on === true).map(([k]) => k).filter(isService);
  const wanted = (asked.length ? asked : DEFAULT_REQUESTED[type]).filter((s: Service) => TYPE_SERVICES[type].includes(s));
  const o = cleanOperator(profile.operator ?? profile, nowMs);
  if (o.problem) throw new HttpsError("invalid-argument", o.problem);
  if (type !== "CYCLIST" && !o.out.licenceClass) throw new HttpsError("invalid-argument", "Enter your driving licence class (bicycles don't need one).");
  if ((type === "VAN" || type === "TRUCK") && !o.out.capacityKg) throw new HttpsError("invalid-argument", "Enter your vehicle's load capacity in tonnes.");
  if ((type === "VAN" || type === "TRUCK") && !o.out.bodyType) throw new HttpsError("invalid-argument", "Choose the body type: normal, container or refrigerated.");
  const { licenceNumber, ...pub } = o.out;
  return {
    operatorType: type,
    serviceApprovals: requestServices(type, wanted, {}, nowMs),
    // Declared by the rider; staff check them against the documents and they become `operator` on approval.
    operatorPending: { ...pub, licenceNumberSet: !!licenceNumber, submittedAtMs: nowMs },
    _licenceNumber: licenceNumber,
  };
}

/* ------------------------------------------------------------------ rider */

/** The rider's own services: approval and, if they can't work it now, why. Plus documents and requirements for their type. */
export const rider_operatorProfile = onCall(async (req) => {
  const { uid } = requireUser(req, "RIDER");
  const c = await loadMobility();
  const ref = db.doc(`users/${uid}`);
  const now = Date.now();
  const set = req.data?.set;
  if (set) {
    await db.runTransaction(async (tx) => {
      const r = (await tx.get(ref)).data() ?? {};
      const type = operatorTypeOf(r.vehicle);
      if (!type) throw new HttpsError("failed-precondition", "Add your vehicle first.");
      const u: Record<string, unknown> = { operatorType: type, updatedAt: FieldValue.serverTimestamp() };
      if (set.operator) {
        const o = cleanOperator(set.operator, now);
        if (o.problem) throw new HttpsError("invalid-argument", o.problem);
        const { licenceNumber, ...pub } = o.out;
        // Renewed documents go to review: the dates count once staff have checked the new document.
        u.operatorPending = { ...pub, licenceNumberSet: !!licenceNumber, submittedAtMs: now };
        if (licenceNumber) tx.set(db.doc(`users/${uid}/private/kyc`), { licenceNumber }, { merge: true });
        tx.set(db.doc(`kycQueue/${uid}`), { uid, role: "RIDER", status: "PENDING", documentUpdate: true, submittedAt: FieldValue.serverTimestamp() }, { merge: true });
      }
      // Vehicle features passengers can ask for (air conditioning, child seat, …). Declared by the driver; a passenger
      // who reports a missing feature raises it with staff like any trip issue.
      if (Array.isArray(set.features)) u.vehicleFeatures = Md.cleanFeatures(set.features);
      if (Array.isArray(set.requestServices)) {
        const wanted = set.requestServices.filter(isService) as Service[];
        const bad = wanted.find((s) => !TYPE_SERVICES[type].includes(s));
        if (bad) throw new HttpsError("failed-precondition", `${OPERATOR_LABEL[type]}s can't offer ${SERVICE_LABEL[bad].toLowerCase()}.`);
        u.serviceApprovals = requestServices(type, wanted, approvalsOf(r as any), now);
        u.services = { ...(r.services ?? {}), ...Object.fromEntries(wanted.map((s) => [s, true])) };
      }
      tx.update(ref, u);
    });
  }
  const r = (await ref.get()).data() ?? {};
  const type = operatorTypeOf(r.vehicle);
  const cc = String(r.countryCode ?? "ZM");
  return {
    operatorType: type, operatorLabel: type ? OPERATOR_LABEL[type] : null, vehicle: r.vehicle ?? null,
    services: (type ? TYPE_SERVICES[type] : []).map((s) => {
      const a = approvalOf(r as any, s);
      return { service: s, label: SERVICE_LABEL[s], status: a.status, reason: a.reason ?? null, problem: serviceProblem(r as any, s, c, now) };
    }),
    operator: r.operator ?? null, operatorPending: r.operatorPending ?? null, nextExpiry: nextExpiry(r.operator, now),
    requirements: type ? Object.fromEntries(DOCS.map((k) => [k, { label: DOC_LABEL[k], need: requirementsFor(type, c, cc)[k], files: DOC_FILES[k] }])) : {},
    licenceClasses: r.vehicle ? licenceClassesFor(c, cc, String(r.vehicle)) : [],
    passengerVehicles: passengerVehiclesFor(c, cc),
    vehicleFeatures: r.vehicleFeatures ?? [], featureOptions: Md.VEHICLE_FEATURES.map((id) => ({ id, label: Md.PREFERENCE_LABEL[id] })),
    reliability: { score: reliabilityScore(r.reliability), restrictedUntilMs: r.reliability?.restrictedUntilMs ?? null },
  };
});

/* ------------------------------------------------------------------ reliability */

/** Record a reliability event and apply its consequences (warning, temporary restriction, review). Never throws. */
export async function recordReliability(uid: string, e: Omit<ReliabilityEvent, "atMs">, ctx: { tripId?: string; parcelId?: string; carpoolSeatId?: string; carpoolJourneyId?: string } = {}) {
  try {
    const c = await loadMobility();
    const ref = db.doc(`users/${uid}`);
    const res = await db.runTransaction(async (tx) => {
      const r = (await tx.get(ref)).data();
      if (!r) return null;
      const now = Date.now();
      const out = addReliability(r.reliability, { ...e, atMs: now }, c.reliability, now);
      tx.update(ref, { reliability: out.next });
      if (e.kind === "CANCEL" || e.kind === "FAKE_ARRIVAL")
        tx.set(db.collection("reliabilityEvents").doc(), { uid, ...e, ...ctx, avoidable: out.avoidable, fake: out.fake, restrict: out.restrict, review: out.review, at: FieldValue.serverTimestamp() });
      if (out.review) tx.set(db.collection("opsAlerts").doc(), { type: "DRIVER_RELIABILITY_REVIEW", riderUid: uid, avoidable: out.avoidable, fake: out.fake, ...ctx, createdAt: FieldValue.serverTimestamp() });
      return out;
    });
    if (res?.restrict) await notify(uid, "New requests paused", `After repeated ${e.kind === "FAKE_ARRIVAL" ? "arrivals marked away from the pickup" : "cancellations"}, you won't get new requests for ${c.reliability.restrictHours} hours.`, "RELIABILITY", "selo://rider/home");
    else if (res?.warn) await notify(uid, "Please avoid cancelling", "Cancelling accepted trips leaves passengers waiting. More cancellations will pause new requests for a while.", "RELIABILITY", "selo://rider/home");
  } catch (err) { logger.warn("reliability", uid, String(err)); }
}

/* ------------------------------------------------------------------ back office */

/** Super Admin: country passenger vehicles, car parcels, carpool, load limits, document rules, licence classes, reliability. */
export const admin_mobility_config = onCall(async (req) => {
  const a = requireAdmin(req, "operations", "compliance", "finance");
  const before = await loadMobility(true);
  if (!req.data?.set) return { config: before, defaults: { passengerVehicles: DEFAULT_PASSENGER_VEHICLES, authorisable: AUTHORISABLE_PASSENGER_VEHICLES } };
  if (a.role !== "super_admin") throw new HttpsError("permission-denied", "Only a Super Admin changes mobility rules.");
  const next = mergeMobility({ ...before, ...req.data.set });
  // Authorising more vehicles to carry passengers, or switching carpooling on, is a production change.
  const widened = Object.entries(next.passengerVehicles).flatMap(([cc, list]) => list.filter((v) => !passengerVehiclesFor(before, cc).includes(v)).map((v) => `${v} in ${cc}`));
  const carpoolOn = Object.entries(next.carpool).filter(([cc, on]) => on && before.carpool[cc] !== true).map(([cc]) => cc);
  // Negotiated fares and business rides change how money is agreed and limited: switching them on is a production change too.
  const offersOn = Object.entries(next.booking.offers).filter(([cc, on]) => on && before.booking.offers[cc] !== true).map(([cc]) => `driver offers in ${cc}`);
  const corpOn = Object.entries(next.booking.corporate).filter(([cc, on]) => on && before.booking.corporate[cc] !== true).map(([cc]) => `business rides in ${cc}`);
  if ((widened.length || carpoolOn.length || offersOn.length || corpOn.length) && String(req.data?.confirm ?? "") !== "AUTHORISE")
    throw new HttpsError("failed-precondition", `This authorises ${[...widened.map((w) => `passengers by ${w}`), ...carpoolOn.map((cc) => `carpooling in ${cc}`), ...offersOn, ...corpOn].join(", ")}. It's a production change: type AUTHORISE to confirm.`);
  await db.doc(MOBILITY_REF).set({ ...next, updatedAt: FieldValue.serverTimestamp(), updatedBy: a.email });
  _clearMobilityCache();
  await audit(a, "mobility.config", MOBILITY_REF, before, next);
  return { config: next };
});

/** Approve, reject, suspend or reinstate one service for one rider. The others are untouched. */
export const admin_riderService = onCall(async (req) => {
  const a = requireAdmin(req, "compliance", "operations");
  const uid = str(req.data?.uid, "rider");
  const service = req.data?.service;
  if (!isService(service)) throw new HttpsError("invalid-argument", "Choose a service.");
  const action = String(req.data?.action ?? "");
  if (!["approve", "reject", "suspend", "reinstate"].includes(action)) throw new HttpsError("invalid-argument", "Choose approve, reject, suspend or reinstate.");
  const reason = String(req.data?.reason ?? "").trim().slice(0, 300);
  if (action !== "approve" && reason.length < 5) throw new HttpsError("invalid-argument", "Give the reason (the rider sees it, and it's kept in the audit log).");
  const c = await loadMobility(true);
  const ref = db.doc(`users/${uid}`);
  const files = Object.keys(((await db.doc(`users/${uid}/private/kyc`).get()).get("documents") ?? {}) as Record<string, string>);
  const now = Date.now();
  const { before, after } = await db.runTransaction(async (tx) => {
    const r = (await tx.get(ref)).data();
    if (!r || r.role !== "RIDER") throw new HttpsError("not-found", "Rider not found.");
    const type = operatorTypeOf(r.vehicle);
    if (!type) throw new HttpsError("failed-precondition", "The rider hasn't registered a vehicle.");
    const cur = approvalsOf(r as any);
    const was = approvalOf(r as any, service);
    const u: Record<string, unknown> = { operatorType: type };
    let status: Approval["status"];
    if (action === "approve" || action === "reinstate") {
      if (action === "reinstate" && was.status !== "SUSPENDED") throw new HttpsError("failed-precondition", "Only a suspended service can be reinstated.");
      // Staff have checked the documents: the declared details (licence class, expiry dates) become the operator record.
      const operator = { ...(r.operator ?? {}), ...(r.operatorPending ? Object.fromEntries(Object.entries(r.operatorPending).filter(([k]) => !["submittedAtMs", "licenceNumberSet"].includes(k))) : {}) };
      const p = approvalProblems({ ...(r as any), operator }, service, files, c, now);
      if (p.length) throw new HttpsError("failed-precondition", p.join(" "), { problems: p });
      u.operator = operator; u.operatorPending = null; u.operatorNextExpiryMs = expiryMs(operator);
      status = "APPROVED";
    } else status = action === "reject" ? "REJECTED" : "SUSPENDED";
    const nextA: Approval = { status, reason: reason || null, atMs: now, by: a.email || a.uid };
    u.serviceApprovals = { ...cur, [service]: nextA };
    // Approval switches the service on for the rider; a rejection or suspension is enforced by the approval itself
    // (the rider's own on/off choice is left as it was, so reinstating restores it).
    if (status === "APPROVED") u.services = { ...(r.services ?? {}), [service]: true };
    tx.update(ref, u);
    return { before: was, after: nextA };
  });
  await audit(a, `mobility.service.${action}`, `users/${uid}`, { service, ...before }, { service, ...after });
  const label = SERVICE_LABEL[service];
  await notify(uid, `${label}: ${after.status === "APPROVED" ? "approved" : after.status.toLowerCase()}`,
    after.status === "APPROVED" ? `You can now take ${label.toLowerCase()} requests.` : `${label}: ${reason}`, "SERVICE_APPROVAL", "selo://rider/services");
  return { ok: true, approval: after };
});

/** Lift a reliability restriction early (with a reason). */
export const admin_riderReliability = onCall(async (req) => {
  const a = requireAdmin(req, "operations", "compliance");
  const uid = str(req.data?.uid, "rider");
  const reason = String(req.data?.reason ?? "").trim();
  if (reason.length < 5) throw new HttpsError("invalid-argument", "Give the reason.");
  const ref = db.doc(`users/${uid}`);
  const r = (await ref.get()).data();
  if (!r) throw new HttpsError("not-found", "Rider not found.");
  await ref.update({ "reliability.restrictedUntilMs": null, "reliability.liftedBy": a.email, "reliability.liftReason": reason });
  await audit(a, "mobility.reliability.lift", `users/${uid}`, { restrictedUntilMs: r.reliability?.restrictedUntilMs ?? null }, { restrictedUntilMs: null, reason });
  await notify(uid, "Requests resumed", "You can receive new requests again.", "RELIABILITY", "selo://rider/home");
  return { ok: true };
});

/** Driver registry: operator type, per-service approvals, reliability and document expiry. Area-scoped admins see their area. */
export const admin_mobilityDrivers = onCall(async (req) => {
  const { requireScopedAdmin, inScope } = await import("../franchise/scope");
  const a = await requireScopedAdmin(req, "operations", "compliance", "dispatcher", "support");
  const c = await loadMobility();
  const now = Date.now();
  const filter = String(req.data?.filter ?? "all");
  const snap = await db.collection("users").where("role", "==", "RIDER").limit(500).get();
  const rows = snap.docs.filter((d) => inScope(a.scope, [`country:${d.get("countryCode") ?? "ZM"}`])).map((d) => {
    const r = d.data();
    const type = operatorTypeOf(r.vehicle);
    const services = Object.fromEntries((type ? TYPE_SERVICES[type] : []).map((s) => [s, { ...approvalOf(r as any, s), problem: serviceProblem(r as any, s, c, now) }]));
    return { uid: d.id, name: r.fullName ?? "", msisdn: r.msisdn ?? null, countryCode: r.countryCode ?? "ZM", vehicle: r.vehicle ?? null, plate: r.vehicleDetails?.plate ?? null,
      operatorType: type, accountStatus: r.accountStatus ?? null, kycStatus: r.kycStatus ?? null, services,
      operator: r.operator ?? null, operatorPending: r.operatorPending ?? null, nextExpiry: nextExpiry(r.operator, now),
      reliabilityScore: reliabilityScore(r.reliability), restrictedUntilMs: r.reliability?.restrictedUntilMs ?? null,
      cancels7d: (r.reliability?.events ?? []).filter((e: any) => e.kind === "CANCEL").length };
  }).filter((x) => filter === "pending" ? Object.values(x.services).some((s: any) => s.status === "PENDING") || !!x.operatorPending
    : filter === "restricted" ? (x.restrictedUntilMs ?? 0) > now
    : filter === "expiring" ? !!x.nextExpiry && x.nextExpiry.days <= 30 : true);
  return { drivers: rows, operatorTypes: OPERATOR_TYPES, approvalStates: APPROVAL_STATES };
});

/** One rider's verification view for a service decision: documents on file and what's still missing. */
export const admin_riderServiceCheck = onCall(async (req) => {
  const a = requireAdmin(req, "compliance", "operations");
  const uid = str(req.data?.uid, "rider");
  const c = await loadMobility();
  const [u, k] = await Promise.all([db.doc(`users/${uid}`).get(), db.doc(`users/${uid}/private/kyc`).get()]);
  const r = u.data();
  if (!r) throw new HttpsError("not-found", "Rider not found.");
  const files = Object.keys((k.get("documents") ?? {}) as Record<string, string>);
  const now = Date.now();
  const operator = { ...(r.operator ?? {}), ...(r.operatorPending ?? {}) };
  const type = operatorTypeOf(r.vehicle);
  await audit(a, "mobility.service.view", `users/${uid}`, null, null);
  return { files, licenceNumber: k.get("licenceNumber") ?? null, operator,
    checks: Object.fromEntries((type ? TYPE_SERVICES[type] : []).map((s) => [s, approvalProblems({ ...(r as any), operator }, s, files, c, now)])) };
});

/* ------------------------------------------------------------------ document expiry */

/** Daily: remind riders 30, 7 and 1 days before a licence / insurance / roadworthiness expiry, and on the day. Expired documents block dispatch (serviceProblem). */
export const scheduled_mobilityExpiry = onSchedule({ schedule: "every day 07:10", timeZone: "Africa/Lusaka" }, async () => { await expiryTick(); });

export async function expiryTick(nowMs = Date.now()) {
  const snap = await db.collection("users").where("operatorNextExpiryMs", "<=", nowMs + 31 * 86_400_000).limit(500).get();
  let sent = 0;
  for (const d of snap.docs) {
    const n = nextExpiry(d.get("operator"), nowMs);
    if (!n) continue;
    const bucket = n.days < 0 ? "expired" : n.days <= 1 ? "1" : n.days <= 7 ? "7" : n.days <= 30 ? "30" : null;
    if (!bucket) continue;
    const key = `${n.doc}:${bucket}:${d.get("operatorNextExpiryMs")}`;
    if (d.get("operatorReminded") === key) continue;
    await d.ref.update({ operatorReminded: key });
    const what = n.doc === "licence" ? "driver's licence" : n.doc === "insurance" ? "vehicle insurance" : "roadworthiness certificate";
    await notify(d.id, bucket === "expired" ? `Your ${what} has expired` : `Your ${what} expires soon`,
      bucket === "expired" ? `You won't get requests that need it until you upload the renewed ${what}.` : `It expires in ${n.days} day${n.days === 1 ? "" : "s"}. Upload the renewed one in Services you offer.`,
      "DOCUMENT_EXPIRY", "selo://rider/services");
    sent++;
  }
  return { sent };
}
