/**
 * Super Admin Automotive Control Centre (back office): dealer verification, listing moderation and fraud flags, orders and
 * installments, escrow, settlements and third-party payables, disputes, inspections, configuration, reconciliation and
 * country reports. Role-based: compliance verifies dealers, moderators moderate, finance decides money, super admin configures.
 */
import { FieldValue } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import { HttpsError } from "firebase-functions/v2/https";
import { onCall } from "../activity";
import { db } from "../config";
import { isFailed, isSuccessful, lipila } from "../lipila";
import { audit, notify, requireAdmin } from "../util";
import { AUTO_DEFAULTS, autoConfigProblems, autoWithDefaults, countryCfg, titleOf, type AutoConfig } from "./core";
import { A, autoConfig, clearAutoCache, card, idOf, money, publicUrl, text } from "./store";
import { PAY, adminPartial, adminRelease, issueCodeForAdmin, onVehiclePayment, refundOrder } from "./commerce";
import { afterPublish, orderSummary } from "./market";

const now = () => Date.now();
const signed = async (path: string) => (await getStorage().bucket().file(path).getSignedUrl({ action: "read", expires: now() + 10 * 60_000 }).catch(() => [null]))[0];

/* ------------------------------------------------------------------ overview */

export const admin_auto_overview = onCall(async (req) => {
  requireAdmin(req, "operations", "finance", "compliance", "moderator", "analyst", "support");
  const cc = /^[A-Z]{2}$/.test(String(req.data?.countryCode ?? "")) ? String(req.data.countryCode) : null;
  const scope = <T extends FirebaseFirestore.Query>(q: T) => (cc ? q.where("countryCode", "==", cc) : q) as T;
  const [dealers, vehicles, orders, disputes, flagged, payables, cfg] = await Promise.all([
    scope(A.dealers()).limit(2000).get(), scope(A.vehicles()).select("status", "flagged", "countryCode").limit(5000).get(),
    scope(A.orders()).orderBy("createdAtMs", "desc").limit(2000).get(), scope(A.disputes()).where("status", "==", "OPEN").limit(500).get(),
    scope(A.vehicles()).where("flagged", "==", true).limit(200).get(), db.collection("vehicleServicePayables").where("status", "==", "OWED").limit(500).get(), autoConfig()]);
  const by = (docs: FirebaseFirestore.QueryDocumentSnapshot[], f: string) => docs.reduce<Record<string, number>>((m, d) => { const k = String(d.get(f)); m[k] = (m[k] ?? 0) + 1; return m; }, {});
  const os = orders.docs.map((d) => d.data());
  const sumBy = (cur: string) => ({
    held: os.filter((o) => o.currency === cur && ["RESERVED", "PART_PAID", "PAYMENT_OVERDUE", "FUNDED", "HANDOVER_STARTED", "ACCEPTED", "DISPUTED"].includes(o.status)).reduce((s, o) => s + (o.receivedMinor ?? 0), 0),
    gmv: os.filter((o) => o.currency === cur && o.settlement).reduce((s, o) => s + o.settlement.totalMinor, 0),
    revenue: os.filter((o) => o.currency === cur && o.settlement).reduce((s, o) => s + o.settlement.platformMinor, 0),
    settled: os.filter((o) => o.currency === cur && o.settlement).reduce((s, o) => s + o.settlement.netMinor, 0) });
  const currencies = [...new Set(os.map((o) => o.currency))];
  return {
    dealers: by(dealers.docs, "status"), vehicles: by(vehicles.docs, "status"), orders: by(orders.docs, "status"), openDisputes: disputes.size, flaggedListings: flagged.size,
    payablesOwed: payables.size, money: Object.fromEntries(currencies.map((c) => [c, sumBy(c)])),
    countries: Object.entries(cfg.countries).map(([code, c]) => ({ code, enabled: c.enabled, paymentsEnabled: c.paymentsEnabled, maxTxnMinor: c.maxTxnMinor, commissionPct: c.commissionPct })),
  };
});

/* ------------------------------------------------------------------ dealers */

export const admin_auto_dealers = onCall(async (req) => {
  requireAdmin(req, "compliance", "operations", "support", "moderator");
  const status = String(req.data?.status ?? "PENDING");
  let q: FirebaseFirestore.Query = A.dealers();
  if (status !== "ALL") q = q.where("status", "==", status);
  const s = await q.limit(300).get();
  return { dealers: s.docs.map((d) => ({ uid: d.id, kind: d.get("kind"), status: d.get("status"), name: d.get("businessName") ?? d.get("contactName") ?? "", rep: d.get("repName") ?? null,
    phone: d.get("phone") ?? null, town: d.get("town") ?? null, countryCode: d.get("countryCode"), registrationNumber: d.get("registrationNumber") ?? null,
    docs: Object.keys(d.get("docs") ?? {}), submittedAtMs: d.get("submittedAtMs") ?? null, verifiedAtMs: d.get("verifiedAtMs") ?? null })) };
});

/** One dealer with short-lived links to their verification documents (compliance only). */
export const admin_auto_dealer = onCall(async (req) => {
  const a = requireAdmin(req, "compliance");
  const uid = idOf(req.data?.uid, "seller");
  const d = (await A.dealer(uid).get()).data();
  if (!d) throw new HttpsError("not-found", "Seller not found.");
  const docs = await Promise.all(Object.entries((d.docs ?? {}) as Record<string, string>).map(async ([k, p]) => ({ key: k, url: await signed(p) })));
  const [vs, os] = await Promise.all([A.vehicles().where("dealerUid", "==", uid).limit(100).get(), A.orders().where("dealerUid", "==", uid).limit(100).get()]);
  await audit(a, "auto_dealer_viewed_documents", `dealers/${uid}`, null, null).catch(() => undefined);
  return { dealer: { ...d, uid, docs: undefined, logoUrl: publicUrl(d.logoPath), coverUrl: publicUrl(d.coverPath) }, documents: docs,
    vehicles: vs.docs.map((v) => ({ id: v.id, title: v.get("title"), status: v.get("status"), priceMinor: v.get("priceMinor"), currency: v.get("currency"), flags: v.get("flags") ?? [] })),
    orders: os.docs.map((o) => orderSummary(o.id, o.data())) };
});

/**
 * Verify, reject, suspend or reinstate. Verifying makes waiting listings live; suspending hides live listings
 * (orders already paid continue under escrow). Verification confirms identity and business documents, not any car's condition.
 */
export const admin_auto_dealerDecide = onCall(async (req) => {
  const a = requireAdmin(req, "compliance");
  const uid = idOf(req.data?.uid, "seller");
  const decision = String(req.data?.decision ?? "");
  const note = text(req.data?.note, 500);
  const map: Record<string, [string[], string]> = { VERIFY: [["PENDING", "UNVERIFIED", "REJECTED"], "VERIFIED"], REJECT: [["PENDING"], "REJECTED"], SUSPEND: [["VERIFIED", "PENDING", "UNVERIFIED"], "SUSPENDED"], REINSTATE: [["SUSPENDED"], "VERIFIED"] };
  const m = map[decision];
  if (!m) throw new HttpsError("invalid-argument", "Unknown decision.");
  if ((decision === "REJECT" || decision === "SUSPEND") && note.length < 5) throw new HttpsError("invalid-argument", "Give the reason (the seller sees it).");
  const before = await db.runTransaction(async (tx) => {
    const d = (await tx.get(A.dealer(uid))).data();
    if (!d) throw new HttpsError("not-found", "Seller not found.");
    if (!m[0].includes(d.status)) throw new HttpsError("failed-precondition", `A ${d.status.toLowerCase()} seller can't be changed that way.`);
    tx.update(A.dealer(uid), { status: m[1], decisionNote: note || null, decidedBy: a.uid, decidedAtMs: now(), ...(m[1] === "VERIFIED" ? { verifiedAtMs: d.verifiedAtMs ?? now() } : {}),
      history: FieldValue.arrayUnion({ status: m[1], atMs: now(), by: a.uid, note }) });
    return d.status;
  });
  const vs = await A.vehicles().where("dealerUid", "==", uid).limit(500).get();
  const goLive: string[] = [];
  const batch = db.batch();
  for (const v of vs.docs) {
    if (m[1] === "VERIFIED") {
      batch.update(v.ref, { dealerVerified: true });
      if (v.get("status") === "DRAFT" && v.get("publishRequested") === true) { batch.update(v.ref, { status: "AVAILABLE", publishRequested: false, publishedAtMs: now(), maxListedMinor: v.get("priceMinor") }); goLive.push(v.id); }
      if (v.get("status") === "SUSPENDED" && v.get("suspendedFor") === "dealer") batch.update(v.ref, { status: "AVAILABLE", suspendedFor: null });
    } else if (m[1] === "SUSPENDED" && v.get("status") === "AVAILABLE") batch.update(v.ref, { status: "SUSPENDED", suspendedFor: "dealer", dealerVerified: false });
    else batch.update(v.ref, { dealerVerified: false });
  }
  await batch.commit();
  for (const id of goLive) await afterPublish(id).catch(() => undefined);
  await audit(a, `auto_dealer_${decision.toLowerCase()}`, `dealers/${uid}`, { status: before }, { status: m[1], note });
  const msg = { VERIFIED: goLive.length ? `You're verified. ${goLive.length} listing${goLive.length === 1 ? " is" : "s are"} now live.` : "You're verified. Your listings can go live.",
    REJECTED: `Your verification wasn't approved: ${note}. Update your details and submit again.`, SUSPENDED: `Your car seller profile is suspended: ${note}. Contact support.` } as Record<string, string>;
  await notify(uid, "Car seller verification", msg[m[1]] ?? "Your profile was updated.", "AUTO_DEALER", "selo://dealer").catch(() => undefined);
  return { status: m[1], published: goLive.length };
});

/* ------------------------------------------------------------------ listings */

export const admin_auto_vehicles = onCall(async (req) => {
  requireAdmin(req, "moderator", "operations", "compliance", "support");
  const cfg = await autoConfig();
  let q: FirebaseFirestore.Query = A.vehicles();
  if (req.data?.flagged) q = q.where("flagged", "==", true);
  else if (req.data?.status && req.data.status !== "ALL") q = q.where("status", "==", String(req.data.status));
  const s = await q.limit(300).get();
  return { vehicles: s.docs.map((v) => ({ ...card(v.id, v.data(), cfg), dealerUid: v.get("dealerUid"), flags: v.get("flags") ?? [], adStatus: v.get("ad.status") ?? null, adSource: v.get("ad.source") ?? null,
    views: v.get("views") ?? 0, createdAtMs: v.get("createdAtMs") ?? null })) };
});

/** Suspend, restore or clear flags on a listing (never one with an active purchase: that goes through the order). */
export const admin_auto_vehicleModerate = onCall(async (req) => {
  const a = requireAdmin(req, "moderator", "compliance");
  const id = idOf(req.data?.id, "vehicle");
  const action = String(req.data?.action ?? "");
  const note = text(req.data?.note, 300);
  if (note.length < 3) throw new HttpsError("invalid-argument", "Give a reason.");
  const v = (await A.vehicle(id).get()).data();
  if (!v) throw new HttpsError("not-found", "Listing not found.");
  if (action === "suspend") {
    if (!["AVAILABLE", "PAUSED", "DRAFT"].includes(v.status)) throw new HttpsError("failed-precondition", "This car has an active purchase. Put the order on hold instead.");
    await A.vehicle(id).update({ status: "SUSPENDED", suspendedFor: "moderation", moderationNote: note });
    await notify(v.dealerUid, "Listing suspended", `${v.title}: ${note}`, "AUTO_MODERATION", `selo://dealer/vehicles/${id}`).catch(() => undefined);
  } else if (action === "restore") {
    if (v.status !== "SUSPENDED") throw new HttpsError("failed-precondition", "This listing isn't suspended.");
    await A.vehicle(id).update({ status: "PAUSED", suspendedFor: null, moderationNote: note });
  } else if (action === "clear_flags") await A.vehicle(id).update({ flagged: false, flagsReviewed: FieldValue.arrayUnion({ by: a.uid, note, atMs: now() }) });
  else throw new HttpsError("invalid-argument", "Unknown action.");
  await audit(a, `auto_vehicle_${action}`, `vehicles/${id}`, { status: v.status }, { note });
  return { ok: true };
});

/* ------------------------------------------------------------------ orders */

export const admin_auto_orders = onCall(async (req) => {
  requireAdmin(req, "finance", "operations", "support");
  let q: FirebaseFirestore.Query = A.orders();
  if (req.data?.status && req.data.status !== "ALL") q = q.where("status", "==", String(req.data.status));
  const s = await q.orderBy("createdAtMs", "desc").limit(300).get();
  return { orders: s.docs.map((d) => ({ ...orderSummary(d.id, d.data()), escrowStatus: d.get("escrowStatus"), countryCode: d.get("countryCode"), pendingRef: d.get("pendingRef") ?? null })) };
});

/** Full order for operations: payments, timeline, acceptance, code state (never the code), settlement, dispute. */
export const admin_auto_order = onCall(async (req) => {
  requireAdmin(req, "finance", "operations", "support");
  const id = idOf(req.data?.id, "order");
  const o = (await A.order(id).get()).data();
  if (!o) throw new HttpsError("not-found", "Order not found.");
  const [pays, tl, acc, k, ledger, payables] = await Promise.all([A.payments(id).orderBy("seq").get(), db.collection(`vehicleOrders/${id}/timeline`).orderBy("atMs").get(), A.acceptance(id).get(), A.code(id).get(),
    db.collection("escrow_ledger").where("kind", "==", "vehicle").where("orderId", "==", id).limit(200).get(), db.collection("vehicleServicePayables").where("orderId", "==", id).get()]);
  return { order: { id, ...o, buyerMsisdn: o.buyerMsisdn ? `•••${String(o.buyerMsisdn).slice(-3)}` : null }, payments: pays.docs.map((p) => ({ ...p.data(), msisdn: `•••${String(p.get("msisdn")).slice(-3)}` })),
    timeline: tl.docs.map((t) => t.data()), acceptance: acc.data() ?? null,
    code: k.exists ? { attempts: k.get("attempts"), locked: k.get("locked"), used: k.get("used"), expiresAtMs: k.get("expiresAtMs"), issues: k.get("issues") } : null,
    ledger: ledger.docs.map((l) => ({ ...l.data(), at: l.get("at")?.toMillis?.() ?? null })), payables: payables.docs.map((p) => ({ id: p.id, ...p.data() })) };
});

/** Put an order on hold (blocks payments and release) or lift it. */
export const admin_auto_orderHold = onCall(async (req) => {
  const a = requireAdmin(req, "finance", "operations");
  const id = idOf(req.data?.id, "order");
  const on = req.data?.hold === true;
  const note = text(req.data?.note, 300);
  if (note.length < 3) throw new HttpsError("invalid-argument", "Give a reason.");
  await A.order(id).update({ hold: on ? note : null, updatedAtMs: now() });
  await db.collection(`vehicleOrders/${id}/timeline`).add({ event: on ? "HOLD" : "HOLD_LIFTED", by: a.uid, atMs: now(), note });
  await audit(a, on ? "auto_order_hold" : "auto_order_unhold", `vehicleOrders/${id}`, null, { note });
  return { ok: true };
});

/** Ask the provider for a payment's status and apply it (reconciliation of a callback that never arrived). */
export const admin_auto_paymentCheck = onCall(PAY, async (req) => {
  const a = requireAdmin(req, "finance", "operations");
  const id = idOf(req.data?.orderId, "order");
  const ref = String(req.data?.ref ?? "");
  if (!ref.startsWith(`SELO-VEH-${id}-`)) throw new HttpsError("invalid-argument", "Invalid payment reference.");
  const st = await lipila.status("collection", ref).catch(() => null);
  if (!st) return { status: "UNKNOWN", applied: false };
  const final = isSuccessful(st.status) || isFailed(st.status);
  if (final) await onVehiclePayment(ref, isSuccessful(st.status), st.status, st.message);
  await audit(a, "auto_payment_check", `vehicleOrders/${id}`, null, { ref, status: st.status });
  return { status: st.status, applied: final };
});

/** Issue a fresh code after a lock has been reviewed (the buyer receives it; nobody here sees it). */
export const admin_auto_codeReset = onCall(PAY, async (req) => {
  const a = requireAdmin(req, "operations");
  const id = idOf(req.data?.orderId, "order");
  const note = text(req.data?.note, 300);
  if (note.length < 5) throw new HttpsError("invalid-argument", "Record what you checked.");
  const o = (await A.order(id).get()).data();
  if (!o || !["HANDOVER_STARTED", "ACCEPTED"].includes(o.status)) throw new HttpsError("failed-precondition", "There's no handover in progress.");
  await A.code(id).set({ locked: false, attempts: 0, issues: 0, used: false, expiresAtMs: 0 }, { merge: true });
  await issueCodeForAdmin(id, o, countryCfg(await autoConfig(), o.countryCode), a.uid);
  await audit(a, "auto_code_reset", `vehicleOrders/${id}`, null, { note });
  return { ok: true };
});

/* ------------------------------------------------------------------ disputes */

export const admin_auto_disputes = onCall(async (req) => {
  requireAdmin(req, "finance", "operations", "support");
  const status = String(req.data?.status ?? "OPEN");
  const s = await (status === "ALL" ? A.disputes() : A.disputes().where("status", "==", status)).orderBy("createdAtMs", "desc").limit(200).get();
  return { disputes: await Promise.all(s.docs.map(async (d) => ({ id: d.id, ...d.data(),
    evidenceUrls: await Promise.all(((d.get("evidence") ?? []) as string[]).concat(...((d.get("messages") ?? []) as any[]).map((m) => m.evidence ?? [])).slice(0, 20).map(signed)) }))) };
});

/**
 * Finance decides: RELEASE to the dealer, PARTIAL (refund part, settle the rest), REFUND everything, or RESUME (no fault,
 * the purchase continues). Money only moves on this explicit decision — never on a timer.
 */
export const admin_auto_disputeDecide = onCall(PAY, async (req) => {
  const a = requireAdmin(req, "finance");
  const ref = A.dispute(String(req.data?.disputeId ?? "").slice(0, 80));
  const decision = String(req.data?.decision ?? "");
  const note = text(req.data?.note, 800);
  if (note.length < 10) throw new HttpsError("invalid-argument", "Explain the decision (both sides see it).");
  const d = (await ref.get()).data();
  if (!d || d.status !== "OPEN") throw new HttpsError("failed-precondition", "This dispute isn't open.");
  const id = d.orderId as string;
  const o = (await A.order(id).get()).data()!;
  let result: unknown = null;
  if (decision === "RELEASE") result = await adminRelease(id, a.uid, note);
  else if (decision === "PARTIAL") result = await adminPartial(id, Math.round(Number(req.data?.refundMinor)), a.uid, note);
  else if (decision === "REFUND") { if (!(await refundOrder(id, `SeloNaChipa decided the problem report in your favour: ${note}`, a.uid, "REFUNDED", ["DISPUTED", "FUNDED", "PART_PAID", "PAYMENT_OVERDUE", "HANDOVER_STARTED", "ACCEPTED"], true)))
    throw new HttpsError("failed-precondition", "This order can't be refunded now."); }
  else if (decision === "RESUME") {
    const back = (o.prevStatus ?? "FUNDED") as string;
    await A.order(id).update({ status: o.status === "DISPUTED" ? (back === "ACCEPTED" ? "HANDOVER_STARTED" : back) : o.status, disputeOpen: false, hold: null, ...(back === "ACCEPTED" ? { acceptedAtMs: null } : {}), updatedAtMs: now() });
    await db.collection(`vehicleOrders/${id}/timeline`).add({ event: "DISPUTE_CLOSED_RESUMED", by: a.uid, atMs: now() });
  } else throw new HttpsError("invalid-argument", "Unknown decision.");
  await ref.update({ status: "DECIDED", decision, decisionNote: note, decidedBy: a.uid, decidedAtMs: now(), refundMinor: decision === "PARTIAL" ? Math.round(Number(req.data?.refundMinor)) : null });
  await A.order(id).update({ disputeOpen: false }).catch(() => undefined);
  await audit(a, `auto_dispute_${decision.toLowerCase()}`, `vehicleDisputes/${ref.id}`, { status: "OPEN" }, { decision, note });
  if (decision === "RESUME") for (const u of [d.buyerUid, d.dealerUid]) await notify(u, "Problem report closed", `${d.number}: ${note} The purchase continues; the money stays in escrow.`, "AUTO_DISPUTE", `selo://cars/orders/${id}`).catch(() => undefined);
  return { ok: true, result };
});

/* ------------------------------------------------------------------ payables and inspections */

export const admin_auto_payables = onCall(async (req) => {
  requireAdmin(req, "finance");
  const s = await db.collection("vehicleServicePayables").where("status", "==", String(req.data?.status ?? "OWED")).limit(300).get();
  return { payables: s.docs.map((p) => ({ id: p.id, ...p.data() })) };
});

/** Finance records that a third-party provider has been paid (outside the app, with its reference). */
export const admin_auto_payablePaid = onCall(async (req) => {
  const a = requireAdmin(req, "finance");
  const ref = db.doc(`vehicleServicePayables/${String(req.data?.id ?? "").slice(0, 100)}`);
  const reference = text(req.data?.reference, 80);
  if (reference.length < 3) throw new HttpsError("invalid-argument", "Enter the payment reference.");
  await db.runTransaction(async (tx) => { const p = (await tx.get(ref)).data(); if (!p || p.status !== "OWED") throw new HttpsError("failed-precondition", "Not owed.");
    tx.update(ref, { status: "PAID", paidReference: reference, paidBy: a.uid, paidAtMs: now() }); });
  await audit(a, "auto_payable_paid", ref.path, null, { reference });
  return { ok: true };
});

export const admin_auto_inspections = onCall(async (req) => {
  requireAdmin(req, "operations", "support");
  const s = await A.inspections().orderBy("createdAtMs", "desc").limit(200).get();
  return { inspections: s.docs.map((d) => ({ id: d.id, ...d.data() })) };
});

/** Operations records the independent inspector, schedule and report. The report is shown apart from seller-declared facts. */
export const admin_auto_inspectionUpdate = onCall(async (req) => {
  const a = requireAdmin(req, "operations");
  const id = idOf(req.data?.id, "inspection");
  const status = String(req.data?.status ?? "");
  if (!["SCHEDULED", "COMPLETED", "CANCELLED"].includes(status)) throw new HttpsError("invalid-argument", "Unknown status.");
  const i = (await A.inspection(id).get()).data();
  if (!i) throw new HttpsError("not-found", "Inspection not found.");
  const upd: Record<string, unknown> = { status, updatedAtMs: now(), updatedBy: a.uid };
  if (req.data?.inspector) upd.inspector = text(req.data.inspector, 100);
  if (req.data?.scheduledAtMs) upd.scheduledAtMs = Number(req.data.scheduledAtMs);
  if (req.data?.priceMinor !== undefined) upd.priceMinor = Math.round(Number(req.data.priceMinor));
  if (status === "COMPLETED") {
    const summary = text(req.data?.summary, 2000);
    if (summary.length < 20) throw new HttpsError("invalid-argument", "Enter the inspector's findings.");
    upd.report = { summary, rating: String(req.data?.rating ?? "").slice(0, 20) || null, inspector: upd.inspector ?? i.inspector ?? null, atMs: now(),
      disclaimer: "Independent inspection report. It describes the car on the day of the inspection only." };
  }
  await A.inspection(id).update(upd);
  await notify(i.buyerUid, status === "COMPLETED" ? "Inspection report ready" : status === "SCHEDULED" ? "Inspection scheduled" : "Inspection cancelled", `${i.vehicleTitle}`, "AUTO_INSPECTION", `selo://cars/${i.vehicleId}`).catch(() => undefined);
  await audit(a, `auto_inspection_${status.toLowerCase()}`, `vehicleInspections/${id}`, { status: i.status }, { status });
  return { ok: true };
});

/* ------------------------------------------------------------------ configuration */

export const admin_auto_config = onCall(async (req) => {
  requireAdmin(req, "finance", "operations", "compliance");
  const [cfg, vers] = await Promise.all([autoConfig(true), db.collection("autoConfig/main/versions").orderBy("version", "desc").limit(20).get()]);
  return { config: cfg, defaults: AUTO_DEFAULTS, history: vers.docs.map((v) => ({ version: v.get("version"), by: v.get("by"), atMs: v.get("atMs"), note: v.get("note") ?? null })) };
});

/**
 * Save the configuration (super admin). Opening a country to car sales needs "TURN ON"; enabling payments needs
 * "ENABLE PAYMENTS" (confirm the provider's real per-transaction limits first). Every save is versioned and audited.
 */
export const admin_auto_configSave = onCall(async (req) => {
  const a = requireAdmin(req, "super_admin");
  const next: AutoConfig = autoWithDefaults(req.data?.config);
  const cur = await autoConfig(true);
  // The commission and fee per sale are set only under Automotive commission: this save always keeps the current ones.
  for (const [cc, c] of Object.entries(next.countries)) next.countries[cc] = { ...c, commissionPct: countryCfg(cur, cc).commissionPct, platformFeeMinor: countryCfg(cur, cc).platformFeeMinor, serviceCommissionPct: countryCfg(cur, cc).serviceCommissionPct ?? {} };
  const problems = autoConfigProblems(next);
  if (problems.length) throw new HttpsError("invalid-argument", problems.join(" "));
  const confirm = String(req.data?.confirm ?? "").trim().toUpperCase();
  for (const [cc, c] of Object.entries(next.countries)) {
    const was = countryCfg(cur, cc);
    if (c.enabled && !was.enabled && confirm !== "TURN ON" && confirm !== "ENABLE PAYMENTS") throw new HttpsError("failed-precondition", `Type TURN ON to open car sales in ${cc}.`);
    if (c.paymentsEnabled && !was.paymentsEnabled && confirm !== "ENABLE PAYMENTS") throw new HttpsError("failed-precondition", `Type ENABLE PAYMENTS to take car payments in ${cc} (check the provider's per-transaction limits first).`);
    if (c.paymentsEnabled && !c.enabled) throw new HttpsError("invalid-argument", `${cc}: open car sales before enabling payments.`);
  }
  const version = Number((await A.config().get()).get("version") ?? 0) + 1;
  const note = text(req.data?.note, 300);
  const batch = db.batch();
  batch.set(A.config(), { ...JSON.parse(JSON.stringify(next)), version, updatedBy: a.uid, updatedAtMs: now() });
  batch.set(A.version(version), { version, config: JSON.parse(JSON.stringify(next)), before: JSON.parse(JSON.stringify(cur)), by: a.uid, byEmail: a.email, atMs: now(), note });
  await batch.commit();
  clearAutoCache();
  await audit(a, "auto_config_saved", "autoConfig/main", cur, next);
  return { ok: true, version };
});

/* ------------------------------------------------------------------ reconciliation and reports */

/**
 * Checks every vehicle order: confirmed payments vs what the order says was received, and the escrow ledger
 * (held − refunded − released) vs what should still be held. Lists every mismatch; changes nothing.
 */
export const admin_auto_reconcile = onCall({ timeoutSeconds: 300 }, async (req) => {
  const a = requireAdmin(req, "finance");
  const result = await reconcileVehicles();
  await audit(a, "auto_reconcile", "vehicleOrders", null, { checked: result.checked, mismatches: result.mismatches.length });
  return result;
});

export async function reconcileVehicles() {
  const os = await A.orders().orderBy("createdAtMs", "desc").limit(1000).get();
  const mismatches: { orderId: string; number: string; problem: string }[] = [];
  for (const d of os.docs) {
    const o = d.data();
    const [pays, led] = await Promise.all([A.payments(d.id).get(), db.collection("escrow_ledger").where("kind", "==", "vehicle").where("orderId", "==", d.id).get()]);
    const applied = pays.docs.filter((p) => p.get("status") === "CONFIRMED").reduce((s, p) => s + Number(p.get("appliedMinor") ?? 0), 0);
    const held = led.docs.filter((l) => l.get("type") === "HELD").reduce((s, l) => s + l.get("amountNgwee"), 0);
    const out = led.docs.filter((l) => l.get("type") !== "HELD").reduce((s, l) => s + l.get("amountNgwee"), 0);
    const open = ["RESERVED", "PART_PAID", "PAYMENT_OVERDUE", "FUNDED", "HANDOVER_STARTED", "ACCEPTED", "DISPUTED"].includes(o.status);
    if (open && applied !== o.receivedMinor) mismatches.push({ orderId: d.id, number: o.number, problem: `confirmed payments ${applied} ≠ received ${o.receivedMinor}` });
    if (open && held - out !== o.receivedMinor) mismatches.push({ orderId: d.id, number: o.number, problem: `escrow ledger balance ${held - out} ≠ received ${o.receivedMinor}` });
    if (!open && held - out !== 0) mismatches.push({ orderId: d.id, number: o.number, problem: `closed order still has ${held - out} in the escrow ledger` });
    if (o.receivedMinor > o.totalMinor) mismatches.push({ orderId: d.id, number: o.number, problem: "received more than the total" });
    if (o.settlement && o.settlement.netMinor + o.settlement.platformMinor + o.settlement.thirdPartyMinor + Number(o.partialRefundMinor ?? 0) !== o.totalMinor)
      mismatches.push({ orderId: d.id, number: o.number, problem: "settlement lines don't add up to the total" });
  }
  await db.doc("autoStats/reconcile").set({ atMs: now(), checked: os.size, mismatches: mismatches.length }, { merge: true });
  return { checked: os.size, mismatches };
}

/** Country report (CSV): orders, money held, settled, revenue, refunds, disputes in a period. */
export const admin_auto_report = onCall(async (req) => {
  const a = requireAdmin(req, "finance", "analyst");
  const cc = /^[A-Z]{2}$/.test(String(req.data?.countryCode ?? "")) ? String(req.data.countryCode) : "ZM";
  const from = Number(req.data?.fromMs ?? now() - 30 * 86_400_000), to = Number(req.data?.toMs ?? now());
  const s = await A.orders().where("countryCode", "==", cc).where("createdAtMs", ">=", from).where("createdAtMs", "<=", to).orderBy("createdAtMs").limit(5000).get();
  const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const rows = [["order", "created", "vehicle", "dealer", "status", "currency", "total", "received", "refunded", "commission", "platform_fee", "third_party", "dealer_net"].join(",")];
  const t = { total: 0, received: 0, refunded: 0, revenue: 0, net: 0 };
  for (const d of s.docs) {
    const o = d.data(), st = o.settlement;
    rows.push([o.number, new Date(o.createdAtMs).toISOString(), o.vehicleTitle, o.dealerName, o.status, o.currency, o.totalMinor / 100, (o.receivedMinor ?? 0) / 100, (o.refundedMinor ?? 0) / 100,
      st ? (st.commissionMinor + st.serviceCommissionMinor) / 100 : "", st ? st.platformFeeMinor / 100 : "", st ? st.thirdPartyMinor / 100 : "", st ? st.netMinor / 100 : ""].map(esc).join(","));
    t.total += o.totalMinor; t.received += o.receivedMinor ?? 0; t.refunded += o.refundedMinor ?? 0; t.revenue += st?.platformMinor ?? 0; t.net += st?.netMinor ?? 0;
  }
  await audit(a, "auto_report", `autoReport/${cc}`, null, { from, to, rows: s.size });
  return { csv: rows.join("\n"), count: s.size, totals: t, currency: s.docs[0]?.get("currency") ?? null };
});

void money; void titleOf;
