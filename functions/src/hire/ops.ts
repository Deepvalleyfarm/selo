/**
 * Car Hire Phase 2 — rental operations after payment:
 *   driver details (encrypted; parties and staff only) → rental agreement (PDF, document fingerprint) → electronic
 *   signatures (customer and operator) → pre-hire inspection (operator records; customer confirms) → handover (ACTIVE)
 *   → return inspection with deductions limited to the deposit → customer accepts (or automatic acceptance after the
 *   window) → settlement; or dispute → SeloNaChipa decides → settlement.
 *   Paid cancellations before pick-up refund by policy. Overdue returns are flagged.
 *
 * Settlement (once, guarded by escrow_releases/hire_<id>): commission and booking fee become platform revenue, the
 * operator's share (hire charges − commission + deductions) is credited to their Selo Ledger balance (withdrawable),
 * and the rest of the deposit is paid back to the customer's wallet. Every step writes escrow ledger entries and a
 * balanced journal posting.
 */
import { createHash } from "node:crypto";
import { FieldValue, type Transaction } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import { HttpsError } from "firebase-functions/v2/https";
import { logger } from "firebase-functions/v2";
import { onCall } from "../activity";
import { DELIVERY_CODE_SECRET, LIPILA_API_KEY, SMS_SECRETS, db } from "../config";
import { codeSecret } from "../deliveryConfirmation";
import { disburse } from "../escrow";
import { postJournal, writeLedger } from "../ledger";
import { decrypt, encrypt } from "../open/crypto";
import { audit, notify, requireAdmin, requireUser } from "../util";
import {
  BOOKING_LABEL, agreementSections, cancellationRefund, canMove, cleanDeductions, cleanInspection, newDamages, settlement, suggestedCharges,
  can, ownerSplit, type BookingState, type Inspection, type Quote, type StaffPerm, type StaffRole,
} from "./model";
import { textPdf } from "./pdf";
import { H, actingOperator, hireConfig, idOf, money, now, ownsKyc, policyFor, text, timeline } from "./store";

const PAY = { secrets: [...SMS_SECRETS, LIPILA_API_KEY] };
const PII = { secrets: [...SMS_SECRETS, DELIVERY_CODE_SECRET] };
const link = (id: string) => `selo://hire/booking/${id}`;
const piiKey = () => `${codeSecret()}|hire-driver-pii`;
const priv = (id: string, doc: string) => db.doc(`rentals/${id}/private/${doc}`);
const guard = (id: string) => db.doc(`escrow_releases/hire_${id}`);

/** The customer, the operator, or one of the operator's staff (role checked by the caller with `need`). */
async function party(uid: string, id: string, tx?: Transaction, need?: StaffPerm, forCustomer = false) {
  const ref = H.rental(id);
  const r = (tx ? await tx.get(ref) : await ref.get()).data();
  if (!r) throw new HttpsError("not-found", "Booking not found.");
  if (r.customerUid === uid) return { ref, r, isOperator: false, role: null as StaffRole | null };
  if (forCustomer && r.walkIn) { // operator side completing a walk-in customer's step in person
    if (r.operatorUid !== uid) { const st = (await db.doc(`hireStaff/${uid}`).get()).data(); if (st?.active !== true || st.operatorUid !== r.operatorUid) throw new HttpsError("not-found", "Booking not found."); }
    return { ref, r, isOperator: false, role: null as StaffRole | null, inPerson: true };
  }
  if (r.operatorUid === uid) return { ref, r, isOperator: true, role: "owner" as StaffRole };
  const st = (await db.doc(`hireStaff/${uid}`).get()).data();
  if (st?.active !== true || st.operatorUid !== r.operatorUid) throw new HttpsError("not-found", "Booking not found.");
  if (need && !can(st.role, need)) throw new HttpsError("permission-denied", "Your staff role can't do this.");
  return { ref, r, isOperator: true, role: st.role as StaffRole };
}
function move(tx: Transaction, ref: FirebaseFirestore.DocumentReference, r: any, to: BookingState, by: string, extra: Record<string, unknown> = {}, reason?: string) {
  if (r.state !== to && !canMove(r.state, to)) throw new HttpsError("failed-precondition", `This booking is ${BOOKING_LABEL[r.state as BookingState]?.toLowerCase() ?? r.state}.`);
  tx.update(ref, { state: to, updatedAtMs: now(), ...extra });
  timeline(tx, ref.id, to, by, reason ? { reason } : {});
}
const sign = async (p?: string | null) => (p ? (await getStorage().bucket().file(p).getSignedUrl({ action: "read", expires: now() + 10 * 60_000 }).catch(() => [null]))[0] : null);
const signAll = async (ps: string[] = []) => Promise.all(ps.map(sign));

/* ------------------------------------------------------------------ driver details */

/** Customer submits the driver (self-drive) or just next of kin (chauffeur hire). Encrypted at rest. */
export const hire_driverSave = onCall(PII, async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.id, "booking");
  const d = req.data ?? {};
  const t = text;
  const out = await db.runTransaction(async (tx) => {
    const { ref, r, isOperator } = await party(uid, id, tx, undefined, req.data?.forCustomer === true);
    if (isOperator) throw new HttpsError("permission-denied", "Only the customer adds the driver details.");
    if (!["PAYMENT_CONFIRMED", "AGREEMENT_PENDING"].includes(r.state)) throw new HttpsError("failed-precondition", "Driver details are added after payment and before pick-up.");
    const nok = { name: t(d.nextOfKin?.name, 80), phone: t(d.nextOfKin?.phone, 20), relation: t(d.nextOfKin?.relation, 30) };
    if (!nok.name || nok.phone.replace(/\D/g, "").length < 9) throw new HttpsError("invalid-argument", "Add a next of kin with a phone number.");
    let driver: Record<string, unknown> | null = null;
    if (!r.chauffeur) {
      const expiry = Math.round(Number(d.licenceExpiryMs));
      driver = { fullName: t(d.fullName, 80), licenceNo: t(d.licenceNo, 30).toUpperCase(), licenceClass: t(d.licenceClass, 10).toUpperCase(), licenceExpiryMs: expiry,
        dobMs: Number.isFinite(Number(d.dobMs)) ? Math.round(Number(d.dobMs)) : null, licenceFront: String(d.licenceFront ?? ""), licenceBack: String(d.licenceBack ?? "") };
      if (!driver.fullName || String(driver.licenceNo).length < 4) throw new HttpsError("invalid-argument", "Enter the driver's name and licence number.");
      if (!Number.isFinite(expiry) || expiry < r.endMs) throw new HttpsError("failed-precondition", "The driving licence must be valid until the end of the hire.");
      if (!ownsKyc(uid, String(driver.licenceFront)) || !ownsKyc(uid, String(driver.licenceBack))) throw new HttpsError("invalid-argument", "Add photos of both sides of the licence.");
      const v = (await tx.get(H.vehicle(r.vehicleId))).data();
      if (v?.minDriverAge && driver.dobMs) {
        const age = (r.startMs - Number(driver.dobMs)) / (365.25 * 86_400_000);
        if (age < v.minDriverAge) throw new HttpsError("failed-precondition", `The driver must be at least ${v.minDriverAge} for this vehicle.`);
      }
    }
    tx.set(priv(id, "driver"), { blob: encrypt(JSON.stringify({ driver, nextOfKin: nok }), piiKey()), driverName: driver?.fullName ?? null, updatedAtMs: now() });
    const moving = r.state === "PAYMENT_CONFIRMED";
    if (moving) move(tx, ref, r, "AGREEMENT_PENDING", uid);
    tx.update(ref, { driverSubmitted: true, driverName: driver?.fullName ?? null, agreement: null, updatedAtMs: now() }); // details changed → agreement regenerated
    return { r };
  });
  await generateAgreement(id).catch((e) => logger.error("hire agreement failed", { id, e: String(e) }));
  await notify(out.r.operatorUid, "Driver details received", `${out.r.vehicleTitle}: review and sign the rental agreement.`, "HIRE", link(id)).catch(() => undefined);
  return { state: "AGREEMENT_PENDING" };
});

/** Driver details for the operator and staff (decrypted on request; never stored in the booking). */
async function driverFor(id: string) {
  const s = (await priv(id, "driver").get()).data();
  if (!s?.blob) return null;
  const x = JSON.parse(decrypt(s.blob, piiKey()));
  if (x.driver) { x.driver.licenceFrontUrl = await sign(x.driver.licenceFront); x.driver.licenceBackUrl = await sign(x.driver.licenceBack); delete x.driver.licenceFront; delete x.driver.licenceBack; }
  return x;
}
export const hire_driverGet = onCall(PII, async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.id, "booking");
  await party(uid, id);
  return { details: await driverFor(id) };
});

/* ------------------------------------------------------------------ agreement and signatures */

async function generateAgreement(id: string) {
  const r = (await H.rental(id).get()).data();
  if (!r || r.state !== "AGREEMENT_PENDING" || !r.quote) return null;
  const [v, op, drv] = await Promise.all([H.vehicle(r.vehicleId).get(), H.operator(r.operatorUid).get(), priv(id, "driver").get()]);
  let driverName: string | null = null, licenceNo: string | null = null;
  if (drv.exists) { const x = JSON.parse(decrypt(drv.get("blob"), piiKey())); driverName = x.driver?.fullName ?? null; licenceNo = x.driver?.licenceNo ?? null; }
  const clauses = ((op.get("clauses") ?? []) as any[]).filter((c) => c.status === "APPROVED").map((c) => String(c.text));
  const evp = v.get("evPolicy");
  if (evp && (evp.minReturnPct != null || evp.chargePerPctMinor)) clauses.unshift(`Electric vehicle: return with at least ${evp.minReturnPct ?? "the same"}${evp.minReturnPct != null ? "%" : ""} battery charge${evp.chargePerPctMinor ? `; below that, ${money(evp.chargePerPctMinor, r.currency)} per missing percent` : ""}. Charge only with compatible connectors (${v.get("ev")?.connector ?? "as stated"}).`);
  const fmt = (ms: number) => new Date(ms).toLocaleString("en-GB", { timeZone: r.timeZone ?? "Africa/Lusaka", dateStyle: "medium", timeStyle: "short" });
  const sections = agreementSections({ rentalId: id, operatorName: r.operatorName, customerName: r.customerName, driverName, licenceNo, vehicle: r.vehicleTitle,
    registration: v.get("registration") ?? "", startText: fmt(r.startMs), endText: fmt(r.endMs), chauffeur: !!r.chauffeur, currency: r.currency, quote: r.quote as Quote,
    clauses, money: (m) => money(m, r.currency) });
  const version = Number(r.agreementVersion ?? 0) + 1;
  const pdf = textPdf("SeloNaChipa vehicle rental agreement", sections, `Booking ${id} - version ${version}`);
  const hash = createHash("sha256").update(pdf).digest("hex");
  const path = `hire-agreements/${id}/v${version}.pdf`;
  await getStorage().bucket().file(path).save(pdf, { contentType: "application/pdf" });
  await H.rental(id).update({ agreement: { version, path, hash, sections, generatedAtMs: now(), signatures: {} }, agreementVersion: version, updatedAtMs: now() });
  return { version, hash };
}

export const hire_agreement = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.id, "booking");
  const { r } = await party(uid, id);
  if (!r.agreement) return { agreement: null };
  return { agreement: { version: r.agreement.version, hash: r.agreement.hash, sections: r.agreement.sections, signatures: r.agreement.signatures ?? {}, pdfUrl: await sign(r.agreement.path) } };
});

/** Sign the current agreement version (typed full name + acceptance). Both signatures → ready for pick-up inspection. */
export const hire_sign = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.id, "booking");
  const name = text(req.data?.name, 80);
  if (req.data?.accept !== true || name.length < 3) throw new HttpsError("invalid-argument", "Type your full name and accept the agreement.");
  const out = await db.runTransaction(async (tx) => {
    const { ref, r, isOperator, role: staffRole } = await party(uid, id, tx, undefined, req.data?.forCustomer === true);
    if (isOperator && staffRole && !can(staffRole, "sign")) throw new HttpsError("permission-denied", "Only the owner or a manager signs agreements.");
    if (r.state !== "AGREEMENT_PENDING" || !r.agreement) throw new HttpsError("failed-precondition", "There's no agreement to sign yet.");
    if (Number(req.data?.version) !== r.agreement.version || String(req.data?.hash ?? "") !== r.agreement.hash) throw new HttpsError("failed-precondition", "The agreement changed. Review the new version.");
    const role = isOperator ? "operator" : "customer";
    const sigs = { ...(r.agreement.signatures ?? {}), [role]: { uid, name, atMs: now(), ip: req.rawRequest?.ip ?? null, hash: r.agreement.hash, version: r.agreement.version,
      ...(role === "customer" && r.customerUid !== uid ? { inPersonOnOperatorDevice: true } : {}) } };
    tx.update(ref, { "agreement.signatures": sigs, updatedAtMs: now() });
    timeline(tx, id, `SIGNED_BY_${role.toUpperCase()}`, uid);
    if (sigs.customer && sigs.operator) move(tx, ref, r, "READY_FOR_COLLECTION", uid, { signedAtMs: now() });
    return { r, both: !!(sigs.customer && sigs.operator), role };
  });
  const other = out.role === "operator" ? out.r.customerUid : out.r.operatorUid;
  await notify(other, out.both ? "Agreement signed by both" : "Agreement signed", out.both ? `${out.r.vehicleTitle}: ready for the pick-up inspection.` : `${out.r.vehicleTitle}: your signature is needed.`, "HIRE", link(id)).catch(() => undefined);
  return { state: out.both ? "READY_FOR_COLLECTION" : "AGREEMENT_PENDING" };
});

/* ------------------------------------------------------------------ inspections and handover */

/** Operator records the pick-up (pre) or return (post) inspection. Return also proposes deductions. */
export const hire_inspect = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.id, "booking");
  const stage = req.data?.stage === "post" ? "post" : "pre";
  const c = await hireConfig();
  const out = await db.runTransaction(async (tx) => {
    const { ref, r, isOperator, role } = await party(uid, id, tx);
    if (!isOperator) throw new HttpsError("permission-denied", "The operator records inspections; you confirm them.");
    if (role && !can(role, "inspections")) throw new HttpsError("permission-denied", "Your staff role can't record inspections.");
    const ins = cleanInspection(req.data?.inspection, (p) => ownsKyc(uid, p));
    if (typeof ins === "string") throw new HttpsError("invalid-argument", ins);
    if (stage === "pre") {
      if (r.state !== "READY_FOR_COLLECTION") throw new HttpsError("failed-precondition", "Both parties must sign the agreement first.");
      tx.set(priv(id, "pre"), { ...ins, by: uid, atMs: now(), customerConfirmedAtMs: null });
      tx.update(ref, { preInspection: { atMs: now(), confirmed: false }, updatedAtMs: now() });
      timeline(tx, id, "PRE_INSPECTION", uid);
      return { r, stage };
    }
    if (!["ACTIVE", "RETURN_OVERDUE"].includes(r.state)) throw new HttpsError("failed-precondition", "The return inspection is done when the car comes back.");
    const pre = (await tx.get(priv(id, "pre"))).data() as Inspection | undefined;
    if (!pre) throw new HttpsError("failed-precondition", "There's no pick-up inspection to compare with.");
    const q = r.quote as Quote;
    const ded = cleanDeductions(req.data?.deductions, q.depositMinor);
    if (typeof ded === "string") throw new HttpsError("invalid-argument", ded);
    const returnedMs = now();
    const fresh = newDamages(pre, ins);
    const veh = (await tx.get(H.vehicle(r.vehicleId))).data();
    const suggested = suggestedCharges({ startMs: r.startMs, endMs: r.endMs, terms: q.terms, ev: veh?.evPolicy ?? null }, pre, ins, returnedMs, c.returnGraceMin);
    if (ded.some((d) => d.kind === "damage") && !fresh.length) throw new HttpsError("failed-precondition", "A damage deduction needs new damage marked on the return inspection.");
    tx.set(priv(id, "post"), { ...ins, by: uid, atMs: returnedMs, newDamages: fresh, suggested });
    const deadlineMs = returnedMs + c.acceptHours * 3_600_000;
    move(tx, ref, r, "RETURN_INSPECTION", uid, { returnedAtMs: returnedMs, deductions: ded, deductionsMinor: ded.reduce((s, d) => s + d.amountMinor, 0), deadlineMs, acceptByMs: deadlineMs });
    return { r, stage, ded };
  });
  if (stage === "pre") await notify(out.r.customerUid, "Pick-up inspection ready", `${out.r.vehicleTitle}: check the photos and marks, then confirm to collect the car.`, "HIRE", link(id)).catch(() => undefined);
  else await notify(out.r.customerUid, "Car returned", `${out.r.vehicleTitle}: review the return inspection${(out.ded ?? []).length ? " and deductions" : ""} within ${c.acceptHours} hours.`, "HIRE", link(id)).catch(() => undefined);
  return { ok: true };
});

/** Customer confirms the pick-up inspection; the operator then hands over (or the customer's confirmation completes handover). */
export const hire_handover = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.id, "booking");
  const out = await db.runTransaction(async (tx) => {
    const { ref, r, isOperator } = await party(uid, id, tx, undefined, req.data?.forCustomer === true);
    if (r.state !== "READY_FOR_COLLECTION") throw new HttpsError("failed-precondition", "This booking isn't ready for pick-up.");
    const pre = (await tx.get(priv(id, "pre"))).data();
    if (!pre) throw new HttpsError("failed-precondition", "The operator must record the pick-up inspection first.");
    if (isOperator) throw new HttpsError("permission-denied", "The customer confirms the inspection to collect the car.");
    if (now() < r.startMs - 12 * 3_600_000) throw new HttpsError("failed-precondition", "Pick-up opens 12 hours before the hire starts.");
    const veh = (await tx.get(H.vehicle(r.vehicleId))).data();
    if (veh?.trackingRequired === true && r.tracking?.consent !== true) throw new HttpsError("failed-precondition", "This operator requires location sharing during the hire. Turn it on to collect the car.");
    tx.update(priv(id, "pre"), { customerConfirmedAtMs: now(), customerUid: uid });
    move(tx, ref, r, "ACTIVE", uid, { preInspection: { atMs: pre.atMs, confirmed: true }, collectedAtMs: now() });
    return r;
  });
  await notify(out.operatorUid, "Car collected", `${out.vehicleTitle}: the customer confirmed the inspection and the hire has started.`, "HIRE", link(id)).catch(() => undefined);
  return { state: "ACTIVE" };
});

export const hire_inspections = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.id, "booking");
  await party(uid, id);
  const [pre, post] = await Promise.all([priv(id, "pre").get(), priv(id, "post").get()]);
  const view = async (x: any) => (x ? { ...x, photoUrls: await signAll(x.photos), marks: await Promise.all((x.marks ?? []).map(async (m: any) => ({ ...m, photoUrl: await sign(m.photo) }))) } : null);
  return { pre: await view(pre.data()), post: await view(post.data()) };
});

/* ------------------------------------------------------------------ return: accept, dispute, settle */

function walletLines(operatorUid: string, ag: any, operatorMinor: number) {
  const sp = ownerSplit(operatorMinor, ag?.ownerPct);
  return [{ account: `liability:wallet:${operatorUid}`, creditMinor: sp.operatorMinor }, ...(sp.ownerMinor > 0 ? [{ account: `liability:wallet:${ag.ownerUid}`, creditMinor: sp.ownerMinor }] : [])];
}
/** Settle once: revenue, operator credit, deposit refund. Called on acceptance, automatic acceptance or a dispute decision. */
export async function settleHire(id: string, deductionsMinor: number, by: string, note: string) {
  const out = await db.runTransaction(async (tx) => {
    const ref = H.rental(id);
    const [rs, gs] = await Promise.all([tx.get(ref), tx.get(guard(id))]);
    const r = rs.data();
    if (!r || gs.exists) return null;
    if (!["RETURN_INSPECTION", "DISPUTED"].includes(r.state)) throw new HttpsError("failed-precondition", "This hire isn't ready to settle.");
    const q = r.quote as Quote;
    const s = settlement(q, deductionsMinor);
    if (!s.check) throw new Error(`hire ${id}: settlement does not balance`);
    const vs = await tx.get(H.vehicle(r.vehicleId));
    const agId: string | null = vs.get("managementAgreementId") ?? null;
    const ag = agId ? (await tx.get(db.doc(`managementAgreements/${agId}`))).data() : undefined;
    tx.create(guard(id), { kind: "hire", rentalId: id, ...s, by, atMs: now() });
    const L = (type: "RELEASED" | "REFUNDED", leg: any, party: any, amount: number, partyUid: string | null) => amount > 0 && writeLedger(tx, { kind: "hire", orderId: id, type, leg, amountNgwee: amount, party, partyUid, by, note });
    L("RELEASED", "commission", "platform", s.commissionMinor, null);
    L("RELEASED", "booking_fee", "platform", s.bookingFeeMinor, null);
    L("RELEASED", "rental_payment", "operator", q.rentalTotalMinor - s.commissionMinor, r.operatorUid);
    L("RELEASED", "security_deposit", "operator", s.deductionsMinor, r.operatorUid);
    L("REFUNDED", "security_deposit", "payer", s.refundMinor, r.customerUid);
    postJournal(tx, { key: `hst_${id}`, category: "rental_settlement", currency: r.currency, ref: id, meta: { operatorUid: r.operatorUid, customerUid: r.customerUid, by },
      lines: [{ account: "liability:escrow:hire", debitMinor: q.rentalTotalMinor + q.bookingFeeMinor }, { account: "liability:deposits_held", debitMinor: q.depositMinor },
        { account: "revenue:rental_commission", creditMinor: s.commissionMinor }, { account: "revenue:booking_fee", creditMinor: s.bookingFeeMinor },
        ...walletLines(r.operatorUid, ag?.status === "ACTIVE" ? ag : null, s.operatorMinor), { account: "liability:refunds_payable", creditMinor: s.refundMinor }] });
    for (const [k, amt] of [["rental_commission", s.commissionMinor], ["booking_fee", s.bookingFeeMinor]] as const) if (amt > 0)
      tx.set(db.doc(`platformRevenue/rev_hire${k}_${id}`), { source: k, kind: k, rentalId: id, operatorUid: r.operatorUid, countryCode: r.countryCode, currency: r.currency, amountNgwee: amt,
        ...(k === "rental_commission" ? { providerUid: r.operatorUid, customerUid: r.customerUid, grossNgwee: q.rentalTotalMinor } : {}),
        policy: k === "rental_commission" ? q.commissionPolicy : q.bookingFeePolicy, at: FieldValue.serverTimestamp() });
    const split = ownerSplit(s.operatorMinor, ag?.status === "ACTIVE" ? ag.ownerPct : null);
    tx.set(db.doc(`sellerStats/${r.operatorUid}`), { earningsNgwee: FieldValue.increment(split.operatorMinor), monthNgwee: FieldValue.increment(split.operatorMinor), lastCreditAt: FieldValue.serverTimestamp() }, { merge: true });
    tx.set(db.doc(`ledgers/${r.operatorUid}/entries/hire_${id}`), { type: "hire_credit", kind: "hire", rentalId: id, gross: q.rentalTotalMinor, platformFee: s.commissionMinor,
      deductions: s.deductionsMinor, ownerShare: split.ownerMinor, net: split.operatorMinor, balanceDelta: split.operatorMinor, currency: r.currency, item: r.vehicleTitle, status: "CREDITED", note, at: FieldValue.serverTimestamp() });
    if (split.ownerMinor > 0 && ag) {
      tx.set(db.doc(`sellerStats/${ag.ownerUid}`), { earningsNgwee: FieldValue.increment(split.ownerMinor), monthNgwee: FieldValue.increment(split.ownerMinor), lastCreditAt: FieldValue.serverTimestamp() }, { merge: true });
      tx.set(db.doc(`ledgers/${ag.ownerUid}/entries/hireown_${id}`), { type: "hire_owner_share", kind: "hire", rentalId: id, agreementId: agId, ownerPct: ag.ownerPct, net: split.ownerMinor,
        balanceDelta: split.ownerMinor, currency: r.currency, item: r.vehicleTitle, status: "CREDITED", at: FieldValue.serverTimestamp() });
      writeLedger(tx, { kind: "hire", orderId: id, type: "RELEASED", leg: "operator_payout", amountNgwee: split.ownerMinor, party: "seller", partyUid: ag.ownerUid, by, note: `owner share ${ag.ownerPct}%` });
    }
    move(tx, ref, r, "COMPLETED", by, { settlement: { ...s, ...(split.ownerMinor > 0 ? { ownerMinor: split.ownerMinor, ownerUid: ag!.ownerUid, operatorNetMinor: split.operatorMinor } : {}), atMs: now(), by, note }, deadlineMs: null });
    return { r, s };
  });
  if (!out) return null;
  const { r, s } = out;
  if (s.refundMinor > 0) {
    const ref = `SELO-REF-HIRE-${id}`;
    await disburse(ref, "hire_deposit_refund", r.customerUid, s.refundMinor, r.payment?.msisdn ?? r.customerPhone, undefined, { currency: r.currency, rentalId: id });
    await db.runTransaction(async (tx) => postJournal(tx, { key: `hrf_${id}`, category: "deposit_refund", currency: r.currency, ref,
      lines: [{ account: "liability:refunds_payable", debitMinor: s.refundMinor }, { account: "asset:payments_clearing", creditMinor: s.refundMinor }] })).catch(() => undefined);
  }
  await notify(r.customerUid, "Hire complete", s.refundMinor > 0 ? `${money(s.refundMinor, r.currency)} of your deposit is on its way to your wallet.` : "Your hire is complete.", "HIRE", link(id)).catch(() => undefined);
  await notify(r.operatorUid, "Hire settled", `${money(s.operatorMinor, r.currency)} added to your Selo Ledger balance.`, "HIRE", link(id)).catch(() => undefined);
  return s;
}

export const hire_returnAccept = onCall(PAY, async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.id, "booking");
  const { r, isOperator } = await party(uid, id, undefined, undefined, req.data?.forCustomer === true);
  if (isOperator) throw new HttpsError("permission-denied", "The customer accepts the return.");
  if (r.state !== "RETURN_INSPECTION") throw new HttpsError("failed-precondition", "There's nothing to accept.");
  const s = await settleHire(id, r.deductionsMinor ?? 0, uid, "Accepted by the customer");
  return { state: "COMPLETED", settlement: s };
});

/** Customer disputes the return deductions (or a problem before pick-up). SeloNaChipa reviews. */
export const hire_dispute = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.id, "booking");
  const reason = text(req.data?.reason, 1000);
  if (reason.length < 10) throw new HttpsError("invalid-argument", "Explain what's wrong (at least 10 characters).");
  const evidence = (Array.isArray(req.data?.evidence) ? req.data.evidence : []).slice(0, 8).map(String);
  if (evidence.some((p: string) => !ownsKyc(uid, p))) throw new HttpsError("invalid-argument", "Invalid photo.");
  const out = await db.runTransaction(async (tx) => {
    const { ref, r, isOperator } = await party(uid, id, tx);
    if (!["RETURN_INSPECTION", "PAYMENT_CONFIRMED", "AGREEMENT_PENDING", "READY_FOR_COLLECTION", "ACTIVE", "RETURN_OVERDUE"].includes(r.state)) throw new HttpsError("failed-precondition", "This booking can't be disputed now.");
    tx.set(db.doc(`autoCases/hire_${id}`), { kind: "hire", rentalId: id, raisedBy: isOperator ? "operator" : "customer", raisedByUid: uid, reason, evidence, stateBefore: r.state,
      operatorUid: r.operatorUid, customerUid: r.customerUid, status: "OPEN", deductionsMinor: r.deductionsMinor ?? 0, depositMinor: r.quote?.depositMinor ?? 0, currency: r.currency, atMs: now() });
    move(tx, ref, r, "DISPUTED", uid, { disputeOpen: true, deadlineMs: null }, reason.slice(0, 200));
    return { r, isOperator };
  });
  await notify(out.isOperator ? out.r.customerUid : out.r.operatorUid, "Booking under review", `${out.r.vehicleTitle}: SeloNaChipa is reviewing a dispute. The money stays held until it's decided.`, "HIRE", link(id)).catch(() => undefined);
  return { state: "DISPUTED" };
});

/* ------------------------------------------------------------------ paid cancellations */

async function cancelPaid(id: string, by: "customer" | "operator" | "platform", byUid: string, reason: string, override?: number) {
  const c = await hireConfig(true);
  const r0 = (await H.rental(id).get()).data();
  if (!r0) throw new HttpsError("not-found", "Booking not found.");
  const fee = by === "customer" ? await policyFor("cancellation_fee", r0.countryCode, r0.currency, r0.categoryId, null, now(), true) : null;
  const out = await db.runTransaction(async (tx) => {
    const ref = H.rental(id);
    const [rs, gs] = await Promise.all([tx.get(ref), tx.get(guard(id))]);
    const r = rs.data();
    if (!r || gs.exists) throw new HttpsError("failed-precondition", "This booking was already settled.");
    const allowed = by === "platform" ? ["PAYMENT_CONFIRMED", "AGREEMENT_PENDING", "READY_FOR_COLLECTION", "DISPUTED"] : ["PAYMENT_CONFIRMED", "AGREEMENT_PENDING", "READY_FOR_COLLECTION"];
    if (!allowed.includes(r.state)) throw new HttpsError("failed-precondition", "This booking can't be cancelled now. Contact support.");
    if (by === "customer" && now() >= r.startMs) throw new HttpsError("failed-precondition", "The hire has started. Contact support.");
    const q = r.quote as Quote;
    const cr = cancellationRefund(q, by, fee, c.bookingFeeRefundable);
    const refundMinor = override != null ? Math.max(0, Math.min(q.payableMinor, Math.round(override))) : cr.refundMinor;
    const kept = q.payableMinor - refundMinor;
    const operatorMinor = override != null ? Math.max(0, kept - (c.bookingFeeRefundable ? 0 : Math.min(kept, q.bookingFeeMinor))) : cr.operatorFeeMinor;
    const platformMinor = kept - operatorMinor;
    const rel = [...(r.days ?? [])].map((k: string) => H.day(r.vehicleId, k));
    const snaps = rel.length ? await tx.getAll(...rel) : [];
    tx.create(guard(id), { kind: "hire_cancel", rentalId: id, refundMinor, operatorMinor, platformMinor, by: byUid, atMs: now() });
    snaps.filter((s) => s.exists && s.get("rentalId") === id).forEach((s) => tx.delete(s.ref));
    if (snaps.length) tx.update(H.vehicle(r.vehicleId), { busyDays: FieldValue.arrayRemove(...snaps.map((s) => s.id)) });
    if (refundMinor > 0) writeLedger(tx, { kind: "hire", orderId: id, type: "REFUNDED", leg: "refund", amountNgwee: refundMinor, party: "payer", partyUid: r.customerUid, by: byUid, note: reason });
    if (operatorMinor > 0) writeLedger(tx, { kind: "hire", orderId: id, type: "RELEASED", leg: "rental_payment", amountNgwee: operatorMinor, party: "operator", partyUid: r.operatorUid, by: byUid, note: "cancellation fee" });
    if (platformMinor > 0) writeLedger(tx, { kind: "hire", orderId: id, type: "RELEASED", leg: "booking_fee", amountNgwee: platformMinor, party: "platform", by: byUid, note: "kept on cancellation" });
    postJournal(tx, { key: `hcx_${id}`, category: "rental_cancellation", currency: r.currency, ref: id, meta: { by },
      lines: [{ account: "liability:escrow:hire", debitMinor: q.rentalTotalMinor + q.bookingFeeMinor }, { account: "liability:deposits_held", debitMinor: q.depositMinor },
        { account: "liability:refunds_payable", creditMinor: refundMinor }, { account: `liability:wallet:${r.operatorUid}`, creditMinor: operatorMinor },
        { account: "revenue:cancellation", creditMinor: platformMinor }] });
    if (operatorMinor > 0) {
      tx.set(db.doc(`sellerStats/${r.operatorUid}`), { earningsNgwee: FieldValue.increment(operatorMinor), lastCreditAt: FieldValue.serverTimestamp() }, { merge: true });
      tx.set(db.doc(`ledgers/${r.operatorUid}/entries/hirecx_${id}`), { type: "hire_cancellation_fee", kind: "hire", rentalId: id, net: operatorMinor, balanceDelta: operatorMinor, currency: r.currency, status: "CREDITED", at: FieldValue.serverTimestamp() });
    }
    if (platformMinor > 0) tx.set(db.doc(`platformRevenue/rev_hirecx_${id}`), { source: "cancellation", kind: "cancellation_fee", rentalId: id, currency: r.currency, amountNgwee: platformMinor, at: FieldValue.serverTimestamp() });
    tx.update(ref, { state: "CANCELLED", cancel: { by, reason, atMs: now(), refundMinor }, deadlineMs: null, updatedAtMs: now() });
    timeline(tx, id, "CANCELLED", byUid, { reason });
    if (r.state === "DISPUTED") tx.set(db.doc(`autoCases/hire_${id}`), { status: "DECIDED", decision: { refundMinor, by: byUid, note: reason, atMs: now() } }, { merge: true });
    return { r, refundMinor };
  });
  if (out.refundMinor > 0) {
    const ref = `SELO-REF-HIRE-${id}`;
    await disburse(ref, "hire_refund", out.r.customerUid, out.refundMinor, out.r.payment?.msisdn ?? out.r.customerPhone, undefined, { currency: out.r.currency, rentalId: id });
    await db.runTransaction(async (tx) => postJournal(tx, { key: `hrf_${id}`, category: "rental_refund", currency: out.r.currency, ref,
      lines: [{ account: "liability:refunds_payable", debitMinor: out.refundMinor }, { account: "asset:payments_clearing", creditMinor: out.refundMinor }] })).catch(() => undefined);
  }
  for (const u of [out.r.customerUid, out.r.operatorUid]) await notify(u, "Paid booking cancelled", `${out.r.vehicleTitle}: ${out.refundMinor > 0 ? `${money(out.refundMinor, out.r.currency)} refunded to the customer.` : "no refund due."}`, "HIRE", link(id)).catch(() => undefined);
  return { state: "CANCELLED", refundMinor: out.refundMinor };
}

export const hire_cancelPaid = onCall(PAY, async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.id, "booking");
  const { isOperator, role } = await party(uid, id);
  if (isOperator && role && !can(role, "sign")) throw new HttpsError("permission-denied", "Only the owner or a manager cancels paid bookings.");
  if (req.data?.confirm !== true) throw new HttpsError("invalid-argument", "Confirm the cancellation.");
  return cancelPaid(id, isOperator ? "operator" : "customer", uid, text(req.data?.reason ?? (isOperator ? "Cancelled by the operator" : "Cancelled by the customer"), 200));
});

/** What a paid cancellation would refund right now (shown before the customer confirms). */
export const hire_cancelQuote = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.id, "booking");
  const { r, isOperator } = await party(uid, id);
  if (!r.quote) return { refundMinor: 0 };
  const c = await hireConfig();
  const fee = isOperator ? null : await policyFor("cancellation_fee", r.countryCode, r.currency, r.categoryId, null);
  return { currency: r.currency, ...cancellationRefund(r.quote, isOperator ? "operator" : "customer", fee, c.bookingFeeRefundable) };
});

/* ------------------------------------------------------------------ operator: clauses, dashboard */

export const hire_clauseSubmit = onCall(async (req) => {
  const { uid } = requireUser(req);
  const t = text(req.data?.text, 600);
  if (t.length < 15) throw new HttpsError("invalid-argument", "Write the clause in full.");
  const ref = H.operator(uid);
  const o = (await ref.get()).data();
  if (!o || o.status !== "VERIFIED") throw new HttpsError("failed-precondition", "Only verified operators can add terms.");
  if ((o.clauses ?? []).length >= 10) throw new HttpsError("resource-exhausted", "Up to 10 additional terms.");
  await ref.update({ clauses: FieldValue.arrayUnion({ id: `c${now()}`, text: t, status: "PENDING", atMs: now() }) });
  return { status: "PENDING", message: "Sent to SeloNaChipa for approval. Approved terms are added to new agreements." };
});

export const hire_operatorDashboard = onCall(async (req) => {
  const { uid: me } = requireUser(req);
  const { opUid: uid } = await actingOperator(me, "finance");
  const s = await H.rentals().where("operatorUid", "==", uid).orderBy("createdAtMs", "desc").limit(500).get();
  const t = now();
  const rows = s.docs.map((d) => ({ id: d.id, ...(d.data() as any) }));
  const by = (st: string[]) => rows.filter((r) => st.includes(r.state));
  const sum = (xs: any[], f: (r: any) => number) => xs.reduce((a, r) => a + (f(r) || 0), 0);
  const completed = by(["COMPLETED"]);
  return {
    counts: Object.fromEntries(["PENDING_OPERATOR", "QUOTED", "AWAITING_PAYMENT", "PAYMENT_CONFIRMED", "AGREEMENT_PENDING", "READY_FOR_COLLECTION", "ACTIVE", "RETURN_OVERDUE", "RETURN_INSPECTION", "DISPUTED", "COMPLETED"].map((k) => [k, by([k]).length])),
    heldMinor: sum(by(["PAYMENT_CONFIRMED", "AGREEMENT_PENDING", "READY_FOR_COLLECTION", "ACTIVE", "RETURN_OVERDUE", "RETURN_INSPECTION", "DISPUTED"]), (r) => r.quote?.rentalTotalMinor - (r.quote?.commissionPreviewMinor ?? 0)),
    earnedMinor: sum(completed, (r) => r.settlement?.operatorMinor), commissionMinor: sum(completed, (r) => r.settlement?.commissionMinor),
    depositsHeldMinor: sum(by(["PAYMENT_CONFIRMED", "AGREEMENT_PENDING", "READY_FOR_COLLECTION", "ACTIVE", "RETURN_OVERDUE", "RETURN_INSPECTION", "DISPUTED"]), (r) => r.quote?.depositMinor),
    currency: rows[0]?.currency ?? "ZMW",
    upcoming: rows.filter((r) => ["READY_FOR_COLLECTION", "AGREEMENT_PENDING", "PAYMENT_CONFIRMED"].includes(r.state) && r.startMs > t - 86_400_000).sort((a, b) => a.startMs - b.startMs).slice(0, 10)
      .map((r) => ({ id: r.id, vehicleTitle: r.vehicleTitle, customerName: r.customerName, startMs: r.startMs, state: r.state })),
    returns: rows.filter((r) => ["ACTIVE", "RETURN_OVERDUE"].includes(r.state)).sort((a, b) => a.endMs - b.endMs).slice(0, 10)
      .map((r) => ({ id: r.id, vehicleTitle: r.vehicleTitle, customerName: r.customerName, endMs: r.endMs, state: r.state })),
  };
});

/* ------------------------------------------------------------------ scheduled: overdue, automatic acceptance */

export async function hireOpsTick(nowMs = now()) {
  const c = await hireConfig(true);
  let n = 0;
  const due = await H.rentals().where("state", "==", "ACTIVE").where("endMs", "<", nowMs - c.returnGraceMin * 60_000).limit(200).get();
  for (const d of due.docs) {
    const ok = await db.runTransaction(async (tx) => { const r = (await tx.get(d.ref)).data(); if (r?.state !== "ACTIVE") return null; move(tx, d.ref, r, "RETURN_OVERDUE", "system", { overdueAtMs: nowMs }); return r; }).catch(() => null);
    if (!ok) continue; n++;
    await notify(ok.customerUid, "Car return overdue", `${ok.vehicleTitle} was due back at ${new Date(ok.endMs).toISOString().slice(11, 16)} UTC. Return it or contact the operator; late charges may apply.`, "HIRE", link(d.id)).catch(() => undefined);
    await notify(ok.operatorUid, "Return overdue", `${ok.vehicleTitle} hasn't been returned by ${ok.customerName}.`, "HIRE", link(d.id)).catch(() => undefined);
  }
  const accept = await H.rentals().where("state", "==", "RETURN_INSPECTION").where("deadlineMs", "<", nowMs).limit(100).get();
  for (const d of accept.docs) { await settleHire(d.id, Number(d.get("deductionsMinor") ?? 0), "system", "Accepted automatically after the review window").catch((e) => logger.error("hire auto-settle", { id: d.id, e: String(e) })); n++; }
  return n;
}

/* ------------------------------------------------------------------ admin: disputes, clauses, paid cancellations */

export const admin_hire_disputes = onCall(async (req) => {
  requireAdmin(req, "operations", "support", "finance");
  const s = await db.collection("autoCases").where("kind", "==", "hire").orderBy("atMs", "desc").limit(200).get();
  return { cases: await Promise.all(s.docs.map(async (d) => ({ id: d.id, ...d.data(), evidenceUrls: await signAll(d.get("evidence") ?? []) }))) };
});

/** Decide a dispute: settle with a deduction (return disputes) or cancel with a refund (before pick-up). */
export const admin_hire_disputeDecide = onCall(PAY, async (req) => {
  const a = requireAdmin(req, "operations", "finance");
  const id = idOf(req.data?.rentalId, "booking");
  const note = text(req.data?.note, 500);
  if (note.length < 10) throw new HttpsError("invalid-argument", "Explain the decision (both sides see it).");
  const cs = (await db.doc(`autoCases/hire_${id}`).get()).data();
  if (!cs || cs.status !== "OPEN") throw new HttpsError("failed-precondition", "There's no open dispute for this booking.");
  let result: any;
  if (["RETURN_INSPECTION", "ACTIVE", "RETURN_OVERDUE"].includes(cs.stateBefore)) {
    if (cs.stateBefore !== "RETURN_INSPECTION") throw new HttpsError("failed-precondition", "The car must be returned and inspected before this dispute can be settled.");
    const ded = Math.round(Number(req.data?.deductionMinor));
    if (!Number.isFinite(ded) || ded < 0 || ded > cs.depositMinor) throw new HttpsError("invalid-argument", "The deduction must be between zero and the deposit.");
    result = await settleHire(id, ded, a.uid, `Dispute decided: ${note}`);
  } else {
    result = await cancelPaid(id, "platform", a.uid, `Dispute decided: ${note}`, req.data?.refundMinor != null ? Number(req.data.refundMinor) : undefined);
  }
  await db.doc(`autoCases/hire_${id}`).set({ status: "DECIDED", decision: { ...req.data, note, by: a.uid, atMs: now() } }, { merge: true });
  await audit(a, "hire.dispute.decide", `rentals/${id}`, cs, req.data, req.rawRequest?.ip);
  return { ok: true, result };
});

export const admin_hire_clauses = onCall(async (req) => {
  requireAdmin(req, "compliance");
  const s = await H.operators().where("status", "==", "VERIFIED").limit(500).get();
  return { clauses: s.docs.flatMap((d) => ((d.get("clauses") ?? []) as any[]).map((c) => ({ ...c, operatorUid: d.id, operatorName: d.get("businessName") || d.get("contactName") }))) };
});
export const admin_hire_clauseDecide = onCall(async (req) => {
  const a = requireAdmin(req, "compliance");
  const uid = idOf(req.data?.operatorUid, "operator");
  const cid = String(req.data?.clauseId ?? "");
  const to = req.data?.approve === true ? "APPROVED" : "REJECTED";
  await db.runTransaction(async (tx) => {
    const ref = H.operator(uid);
    const o = (await tx.get(ref)).data();
    const list = ((o?.clauses ?? []) as any[]).map((c) => (c.id === cid ? { ...c, status: to, decidedBy: a.uid, decidedAtMs: now() } : c));
    if (!list.some((c) => c.id === cid)) throw new HttpsError("not-found", "Clause not found.");
    tx.update(ref, { clauses: list });
  });
  await audit(a, "hire.clause.decide", `hireOperators/${uid}`, null, { clauseId: cid, status: to }, req.rawRequest?.ip);
  await notify(uid, to === "APPROVED" ? "Rental term approved" : "Rental term not approved", to === "APPROVED" ? "It's added to new agreements." : text(req.data?.note ?? "See the back office note.", 200), "HIRE", "selo://hire/operator").catch(() => undefined);
  return { status: to };
});
