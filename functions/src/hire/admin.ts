/**
 * Car Hire — Super Admin: Automotive Management Centre endpoints. Config (countries, timers, payments switch),
 * categories, the Commercial Configuration Centre (versioned policies with maker-checker), operator and vehicle
 * review, bookings, payment exceptions and an overview. Every change is audited.
 */
import { FieldValue } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import { HttpsError } from "firebase-functions/v2/https";
import { onCall } from "../activity";
import { db } from "../config";
import { audit, notify, requireAdmin } from "../util";
import { BOOKING_STATES, STREAMS, STREAM_LABEL, SUGGESTED_CATEGORIES, approvalProblem, categoryId, cleanCategory, cleanPolicy, isCommission, mergeHire, type Policy } from "./model";
import { H, clearHireCache, hireConfig, idOf, isListed, now, operatorPublic, rentalView, text, vehiclePublic } from "./store";
import { markFleet } from "./market";

const ip = (req: any) => req.rawRequest?.ip;
/** Short-lived (10 minute) links to uploaded documents for reviewers; documents are never public. */
async function signDocs(docs: Record<string, string> | undefined) {
  const bucket = getStorage().bucket();
  const out: Record<string, string | null> = {};
  for (const [k, p] of Object.entries(docs ?? {})) out[k] = (await bucket.file(p).getSignedUrl({ action: "read", expires: now() + 10 * 60_000 }).catch(() => [null]))[0];
  return out;
}

/* ------------------------------------------------------------------ config */

export const admin_hire_config = onCall(async (req) => {
  requireAdmin(req, "operations", "finance", "compliance", "analyst");
  return { config: await hireConfig(true), streams: STREAMS.map((s) => ({ id: s, label: STREAM_LABEL[s] })), states: BOOKING_STATES };
});

export const admin_hire_configSave = onCall(async (req) => {
  const a = requireAdmin(req);
  if (a.role !== "super_admin") throw new HttpsError("permission-denied", "Only a Super Admin can change car hire settings.");
  const before = await hireConfig(true);
  const d = req.data ?? {};
  const merged = mergeHire({ ...before, ...d, countries: { ...before.countries, ...(d.countries ?? {}) } });
  const bookingPayments = { ...before.bookingPayments };
  for (const [cc, v] of Object.entries(d.bookingPayments ?? {})) if (/^[A-Z]{2}$/.test(cc) && typeof v === "boolean") bookingPayments[cc] = v;
  await H.config().set({ ...merged, bookingPayments, updatedAtMs: now(), updatedBy: a.uid }, { merge: true });
  clearHireCache();
  await audit(a, "hire.config", "hireConfig/main", before, { ...merged, bookingPayments }, ip(req));
  return { config: await hireConfig(true) };
});

/* ------------------------------------------------------------------ categories */

export const admin_hire_categories = onCall(async (req) => {
  requireAdmin(req, "operations", "compliance", "analyst");
  const s = await H.categories().get();
  return { categories: s.docs.map((d) => ({ id: d.id, ...d.data() })), suggested: SUGGESTED_CATEGORIES };
});
export const admin_hire_categorySave = onCall(async (req) => {
  const a = requireAdmin(req, "operations");
  const c = cleanCategory(req.data);
  if (typeof c === "string") throw new HttpsError("invalid-argument", c);
  const id = req.data?.id ? idOf(req.data.id, "category") : categoryId(c.name);
  const ref = H.category(id);
  const before = (await ref.get()).data() ?? null;
  if (!req.data?.id && before) throw new HttpsError("already-exists", "A category with this name exists.");
  await ref.set({ ...c, updatedAtMs: now(), ...(before ? {} : { createdAtMs: now() }) }, { merge: true });
  await audit(a, "hire.category", `autoCategories/${id}`, before, c, ip(req));
  return { id };
});

/* ------------------------------------------------------------------ commercial policies (maker-checker) */

export const admin_hire_policies = onCall(async (req) => {
  requireAdmin(req, "finance", "operations", "analyst");
  let q: FirebaseFirestore.Query = H.policies();
  if (req.data?.stream) q = q.where("stream", "==", String(req.data.stream));
  const s = await q.limit(500).get();
  return { policies: s.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a: any, b: any) => (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0)) };
});

/** Create a draft, or a new version of an existing policy (the old version keeps running until the new one is approved). */
export const admin_hire_policySave = onCall(async (req) => {
  const a = requireAdmin(req, "finance");
  const p = cleanPolicy(req.data, now());
  if (typeof p === "string") throw new HttpsError("invalid-argument", p);
  if (isCommission(p.stream)) {
    // The country's rate is changed under Automotive commission. Only a different rate for one category or rental type is made here.
    if (a.role !== "super_admin") throw new HttpsError("permission-denied", "Only a Super Admin can change commissions.");
    if (!p.categoryId && !p.period) throw new HttpsError("failed-precondition", "Set this country's rate under Automotive commission. Here you can only add a different rate for one category or rental type.");
  }
  if (p.categoryId && !(await H.category(p.categoryId).get()).exists) throw new HttpsError("invalid-argument", "Unknown category.");
  const supersedes = req.data?.supersedes ? idOf(req.data.supersedes, "policy") : null;
  let version = 1;
  if (supersedes) {
    const old = (await H.policy(supersedes).get()).data();
    if (!old) throw new HttpsError("not-found", "Policy not found.");
    if (old.stream !== p.stream || old.countryCode !== p.countryCode) throw new HttpsError("invalid-argument", "A new version must keep the same stream and country.");
    version = Number(old.version ?? 1) + 1;
  }
  const ref = H.policies().doc();
  await ref.set({ ...p, ...(p.stream === "service_commission" ? { beforeTax: true } : {}), status: "DRAFT", version, supersedes, createdBy: a.uid, createdByEmail: a.email, createdByRole: a.role, approvedBy: null, createdAtMs: now(), updatedAtMs: now(),
    history: [{ status: "DRAFT", by: a.uid, atMs: now() }] });
  await audit(a, "hire.policy.draft", `commercialPolicies/${ref.id}`, null, { ...p, version, supersedes }, ip(req));
  return { id: ref.id, version };
});

export const admin_hire_policySubmit = onCall(async (req) => {
  const a = requireAdmin(req, "finance");
  const ref = H.policy(idOf(req.data?.id, "policy"));
  const p = (await ref.get()).data();
  if (!p) throw new HttpsError("not-found", "Policy not found.");
  if (isCommission(p.stream) && a.role !== "super_admin") throw new HttpsError("permission-denied", "Only a Super Admin can change commissions.");
  if (p.status !== "DRAFT") throw new HttpsError("failed-precondition", "Only a draft can be sent for approval.");
  await ref.update({ status: "PENDING_APPROVAL", submittedBy: a.uid, updatedAtMs: now(), history: FieldValue.arrayUnion({ status: "PENDING_APPROVAL", by: a.uid, atMs: now() }) });
  await audit(a, "hire.policy.submit", ref.path, { status: p.status }, { status: "PENDING_APPROVAL" }, ip(req));
  return { status: "PENDING_APPROVAL" };
});

/** Approve (activates it and retires the version it supersedes) or reject. A second admin when maker-checker is on. */
export const admin_hire_policyDecide = onCall(async (req) => {
  const a = requireAdmin(req, "finance");
  const id = idOf(req.data?.id, "policy");
  const approve = req.data?.decision === "approve";
  const c = await hireConfig(true);
  const out = await db.runTransaction(async (tx) => {
    const ref = H.policy(id);
    const p = (await tx.get(ref)).data() as (Policy & { supersedes?: string | null; createdBy: string; createdByRole?: string }) | undefined;
    if (!p) throw new HttpsError("not-found", "Policy not found.");
    const prob = approvalProblem(p, a.uid, c.makerChecker);
    if (prob) throw new HttpsError("failed-precondition", prob);
    // Finance may be the second person on a commission, but only for a change a Super Admin proposed.
    if (isCommission(p.stream) && a.role !== "super_admin" && p.createdByRole !== "super_admin") throw new HttpsError("permission-denied", "Only a Super Admin can approve this commission.");
    if (!approve) {
      tx.update(ref, { status: "REJECTED", rejectedBy: a.uid, rejectNote: text(req.data?.note ?? "", 200), updatedAtMs: now(), history: FieldValue.arrayUnion({ status: "REJECTED", by: a.uid, atMs: now() }) });
      return { status: "REJECTED", p };
    }
    let old: any = null;
    if (p.supersedes) old = (await tx.get(H.policy(p.supersedes))).data();
    tx.update(ref, { status: "ACTIVE", approvedBy: a.uid, approvedByEmail: a.email, approvedAtMs: now(), updatedAtMs: now(), history: FieldValue.arrayUnion({ status: "ACTIVE", by: a.uid, atMs: now() }) });
    if (old && old.status === "ACTIVE") tx.update(H.policy(p.supersedes!), { status: "RETIRED", retiredBy: a.uid, retiredAtMs: now(), supersededBy: id, updatedAtMs: now(),
      history: FieldValue.arrayUnion({ status: "RETIRED", by: a.uid, atMs: now(), note: `superseded by v${p.version}` }) });
    return { status: "ACTIVE", p };
  });
  clearHireCache();
  await audit(a, `hire.policy.${approve ? "approve" : "reject"}`, `commercialPolicies/${id}`, { status: "PENDING_APPROVAL" }, { status: out.status }, ip(req));
  return { status: out.status };
});

export const admin_hire_policyRetire = onCall(async (req) => {
  const a = requireAdmin(req, "finance");
  const ref = H.policy(idOf(req.data?.id, "policy"));
  const p = (await ref.get()).data();
  if (!p) throw new HttpsError("not-found", "Policy not found.");
  if (isCommission(p.stream)) {
    if (a.role !== "super_admin") throw new HttpsError("permission-denied", "Only a Super Admin can change commissions.");
    if (p.status === "ACTIVE" && !p.categoryId && !p.period) throw new HttpsError("failed-precondition", "Set a new rate under Automotive commission instead of retiring this one.");
  }
  if (!["ACTIVE", "DRAFT"].includes(p.status)) throw new HttpsError("failed-precondition", "This policy can't be retired.");
  await ref.update({ status: "RETIRED", retiredBy: a.uid, retiredAtMs: now(), updatedAtMs: now(), history: FieldValue.arrayUnion({ status: "RETIRED", by: a.uid, atMs: now() }) });
  clearHireCache();
  await audit(a, "hire.policy.retire", ref.path, { status: p.status }, { status: "RETIRED" }, ip(req));
  return { status: "RETIRED" };
});

/* ------------------------------------------------------------------ operators */

export const admin_hire_operators = onCall(async (req) => {
  requireAdmin(req, "compliance", "operations", "support", "analyst");
  let q: FirebaseFirestore.Query = H.operators();
  if (req.data?.status) q = q.where("status", "==", String(req.data.status));
  const s = await q.limit(300).get();
  return { operators: s.docs.map((d) => { const o = d.data(); return { uid: d.id, kind: o.kind, name: o.businessName || o.contactName, contactName: o.contactName, phone: o.phone,
    town: o.town, countryCode: o.countryCode, status: o.status, submittedAtMs: o.submittedAtMs ?? null, docs: Object.keys(o.docs ?? {}) }; }).sort((a: any, b: any) => (b.submittedAtMs ?? 0) - (a.submittedAtMs ?? 0)) };
});

export const admin_hire_operator = onCall(async (req) => {
  requireAdmin(req, "compliance", "operations", "support");
  const uid = idOf(req.data?.uid, "operator");
  const o = (await H.operator(uid).get()).data();
  if (!o) throw new HttpsError("not-found", "Operator not found.");
  const vs = await H.vehicles().where("ownerUid", "==", uid).limit(200).get();
  return { operator: { ...o, public: operatorPublic(uid, o) }, docLinks: await signDocs(o.docs), vehicles: vs.docs.map((d) => ({ id: d.id, title: `${d.get("year")} ${d.get("make")} ${d.get("model")}`, status: d.get("status"), registration: d.get("registration"), sub: d.get("sub") ?? null })) };
});

export const admin_hire_operatorDecide = onCall(async (req) => {
  const a = requireAdmin(req, "compliance");
  const uid = idOf(req.data?.uid, "operator");
  const to = String(req.data?.status ?? "");
  if (!["VERIFIED", "REJECTED", "SUSPENDED", "UNDER_REVIEW"].includes(to)) throw new HttpsError("invalid-argument", "Choose verify, reject, suspend or more information.");
  const note = text(req.data?.note ?? "", 300);
  if (to !== "VERIFIED" && !note) throw new HttpsError("invalid-argument", "Give a reason the operator can act on.");
  const ref = H.operator(uid);
  const o = (await ref.get()).data();
  if (!o) throw new HttpsError("not-found", "Operator not found.");
  await ref.update({ status: to, reviewNote: note || null, reviewedBy: a.uid, reviewedAtMs: now(), ...(to === "VERIFIED" ? { verifiedAtMs: now() } : {}), updatedAtMs: now(),
    history: FieldValue.arrayUnion({ status: to, by: a.uid, atMs: now(), note: note || null }) });
  await markFleet(uid, to === "VERIFIED");
  await audit(a, "hire.operator.decide", ref.path, { status: o.status }, { status: to, note }, ip(req));
  const msg: Record<string, [string, string]> = { VERIFIED: ["You're a verified car hire operator", "Add your vehicles and submit them for approval."],
    REJECTED: ["Car hire application not approved", note], SUSPENDED: ["Car hire operator account suspended", note], UNDER_REVIEW: ["More information needed", note] };
  await notify(uid, msg[to][0], msg[to][1], "HIRE", "selo://hire/operator").catch(() => undefined);
  return { status: to };
});

/* ------------------------------------------------------------------ vehicles */

export const admin_hire_vehicles = onCall(async (req) => {
  requireAdmin(req, "compliance", "operations", "support", "analyst");
  let q: FirebaseFirestore.Query = H.vehicles();
  if (req.data?.status) q = q.where("status", "==", String(req.data.status));
  const s = await q.limit(300).get();
  const t = now();
  return { vehicles: s.docs.map((d) => { const v = d.data(); return { ...vehiclePublic(d.id, v, t), registration: v.registration, status: v.status, sub: v.sub ?? null, listed: isListed(v, t),
    operatorVerified: v.operatorVerified === true, submittedAtMs: v.submittedAtMs ?? null, docs: v.docs ?? {}, vin: v.vin ?? null, ownership: v.ownership }; }) };
});

export const admin_hire_vehicle = onCall(async (req) => {
  requireAdmin(req, "compliance", "operations", "support");
  const id = idOf(req.data?.id, "vehicle");
  const v = (await H.vehicle(id).get()).data();
  if (!v) throw new HttpsError("not-found", "Vehicle not found.");
  const o = (await H.operator(v.ownerUid).get()).data();
  return { vehicle: { ...vehiclePublic(id, v), registration: v.registration, vin: v.vin ?? null, engineNo: v.engineNo ?? null, ownership: v.ownership, status: v.status,
    reviewNote: v.reviewNote ?? null, sub: v.sub ?? null, listed: isListed(v), history: v.history ?? [] }, docLinks: await signDocs(v.docs),
    operator: o ? { uid: v.ownerUid, name: o.businessName || o.contactName, status: o.status, phone: o.phone } : null };
});

export const admin_hire_vehicleDecide = onCall(async (req) => {
  const a = requireAdmin(req, "compliance");
  const id = idOf(req.data?.id, "vehicle");
  const to = String(req.data?.status ?? "");
  if (!["APPROVED", "REJECTED", "SUSPENDED"].includes(to)) throw new HttpsError("invalid-argument", "Choose approve, reject or suspend.");
  const note = text(req.data?.note ?? "", 300);
  if (to !== "APPROVED" && !note) throw new HttpsError("invalid-argument", "Give a reason the operator can act on.");
  const ref = H.vehicle(id);
  const v = (await ref.get()).data();
  if (!v) throw new HttpsError("not-found", "Vehicle not found.");
  if (to === "APPROVED" && !["PENDING_REVIEW", "SUSPENDED", "REJECTED"].includes(v.status)) throw new HttpsError("failed-precondition", "This vehicle isn't waiting for approval.");
  await ref.update({ status: to, reviewNote: note || null, reviewedBy: a.uid, reviewedAtMs: now(), ...(to === "APPROVED" ? { approvedAtMs: now() } : {}), updatedAtMs: now(),
    history: FieldValue.arrayUnion({ status: to, by: a.uid, atMs: now(), note: note || null }) });
  await audit(a, "hire.vehicle.decide", ref.path, { status: v.status }, { status: to, note }, ip(req));
  const title = `${v.make} ${v.model}`;
  await notify(v.ownerUid, to === "APPROVED" ? `${title} approved` : `${title}: ${to === "REJECTED" ? "not approved" : "suspended"}`,
    to === "APPROVED" ? "Choose a listing subscription to start taking bookings." : note, "HIRE", "selo://hire/fleet").catch(() => undefined);
  return { status: to };
});

/* ------------------------------------------------------------------ bookings, exceptions, overview */

export const admin_hire_bookings = onCall(async (req) => {
  requireAdmin(req, "operations", "support", "finance", "analyst");
  let q: FirebaseFirestore.Query = H.rentals();
  if (req.data?.state) q = q.where("state", "==", String(req.data.state));
  const s = await q.orderBy("createdAtMs", "desc").limit(200).get();
  return { bookings: s.docs.map((d) => rentalView(d.id, d.data(), "admin")) };
});

export const admin_hire_booking = onCall(async (req) => {
  requireAdmin(req, "operations", "support", "finance");
  const id = idOf(req.data?.id, "booking");
  const s = await H.rental(id).get();
  if (!s.exists) throw new HttpsError("not-found", "Booking not found.");
  const [tl, led] = await Promise.all([s.ref.collection("timeline").orderBy("atMs").limit(200).get(),
    db.collection("escrow_ledger").where("kind", "==", "hire").where("orderId", "==", id).limit(100).get()]);
  return { booking: { ...rentalView(id, s.data(), "admin"), payment: s.get("payment") ?? null }, timeline: tl.docs.map((d) => d.data()),
    ledger: led.docs.map((d) => ({ id: d.id, ...d.data(), at: undefined })) };
});

export const admin_hire_exceptions = onCall(async (req) => {
  requireAdmin(req, "finance", "operations");
  const s = await db.collection("hirePayExceptions").orderBy("atMs", "desc").limit(200).get();
  return { exceptions: s.docs.map((d) => ({ ref: d.id, ...d.data() })) };
});

export const admin_hire_exceptionResolve = onCall(async (req) => {
  const a = requireAdmin(req, "finance");
  const ref = H.exception(String(req.data?.ref ?? "").slice(0, 80));
  const e = (await ref.get()).data();
  if (!e) throw new HttpsError("not-found", "Not found.");
  const note = text(req.data?.note ?? "", 300);
  if (!note) throw new HttpsError("invalid-argument", "Record how it was resolved (e.g. the refund reference).");
  await ref.update({ status: "RESOLVED", resolvedBy: a.uid, resolvedAtMs: now(), note });
  await audit(a, "hire.exception.resolve", ref.path, { status: e.status }, { status: "RESOLVED", note }, ip(req));
  return { status: "RESOLVED" };
});

export const admin_hire_overview = onCall(async (req) => {
  requireAdmin(req, "operations", "finance", "compliance", "analyst");
  const count = async (q: FirebaseFirestore.Query) => (await q.count().get()).data().count;
  const [opsPending, opsVerified, vehPending, vehApproved, pendingOperator, awaitingPayment, paid, exceptions, policiesPending] = await Promise.all([
    count(H.operators().where("status", "==", "PENDING")), count(H.operators().where("status", "==", "VERIFIED")),
    count(H.vehicles().where("status", "==", "PENDING_REVIEW")), count(H.vehicles().where("status", "==", "APPROVED")),
    count(H.rentals().where("state", "==", "PENDING_OPERATOR")), count(H.rentals().where("state", "==", "AWAITING_PAYMENT")),
    count(H.rentals().where("state", "==", "PAYMENT_CONFIRMED")), count(db.collection("hirePayExceptions").where("status", "==", "OPEN")),
    count(H.policies().where("status", "==", "PENDING_APPROVAL"))]);
  return { operators: { pending: opsPending, verified: opsVerified }, vehicles: { pending: vehPending, approved: vehApproved },
    bookings: { pendingOperator, awaitingPayment, paid }, exceptions, policiesPending, config: await hireConfig() };
});
