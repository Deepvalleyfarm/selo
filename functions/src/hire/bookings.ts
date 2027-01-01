/**
 * Car Hire — bookings. Request (days locked at once), operator confirms within the configured window (default 24 h),
 * quotation priced on the server from the operator's rates and the active commercial policies, customer accepts and
 * pays by mobile money (`SELO-HRP-…`). Unconfirmed requests, expired quotes and unpaid bookings release their days.
 *
 * Money: a confirmed payment is held (escrow ledger HELD entries + a balanced journal posting): rental charges and
 * the booking fee as customer escrow, the deposit as a separate liability. Nothing is released to the operator in
 * Phase 1 — handover, return inspection, settlement, deposit refunds and paid cancellations are Phase 2.
 */
import { FieldValue, type Transaction } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { logger } from "firebase-functions/v2";
import { onCall } from "../activity";
import { LIPILA_API_KEY, SMS_SECRETS, db } from "../config";
import { operatorLabel } from "../domain";
import { lipila } from "../lipila";
import { postJournal, writeLedger } from "../ledger";
import { notify, requireUser } from "../util";
import { BOOKING_LABEL, PROTECTED, buildQuote, canMove, daysBetween, requestProblem, bookableProblem, unitsFor, type BookingState, type QuoteInput, type RentalUnit } from "./model";
import { H, actingOperator, hireConfig, hireFeeNote, idOf, localOf, money, newId, now, policyFor, publicUrl, rentalView, text, timeline } from "./store";

const PAY = { secrets: [...SMS_SECRETS, LIPILA_API_KEY] };
const MAX_OPEN_REQUESTS = 3;
const link = (id: string) => `selo://hire/booking/${id}`;

/** Release a booking's calendar days (only the days this booking holds). */
async function releaseDays(tx: Transaction, r: any, rentalId: string) {
  const refs = (r.days as string[] ?? []).map((k) => H.day(r.vehicleId, k));
  const snaps = refs.length ? await tx.getAll(...refs) : [];
  const mine = snaps.filter((s) => s.exists && s.get("rentalId") === rentalId);
  return () => {
    mine.forEach((s) => tx.delete(s.ref));
    if (mine.length) tx.update(H.vehicle(r.vehicleId), { busyDays: FieldValue.arrayRemove(...mine.map((s) => s.id)), updatedAtMs: now() });
  };
}

function move(tx: Transaction, ref: FirebaseFirestore.DocumentReference, r: any, to: BookingState, by: string, extra: Record<string, unknown> = {}) {
  if (r.state !== to && !canMove(r.state, to)) throw new HttpsError("failed-precondition", `This booking is ${BOOKING_LABEL[r.state as BookingState]?.toLowerCase() ?? r.state}.`);
  tx.update(ref, { state: to, updatedAtMs: now(), ...extra });
  timeline(tx, ref.id, to, by, extra.cancel ? { reason: (extra.cancel as any).reason } : {});
}

/* ------------------------------------------------------------------ customer: request */

export const hire_request = onCall(async (req) => {
  const { uid } = requireUser(req);
  const d = req.data ?? {};
  const vehicleId = idOf(d.vehicleId, "vehicle");
  const unit = String(d.unit ?? "DAY") as RentalUnit;
  const startMs = Math.round(Number(d.startMs)), endMs = Math.round(Number(d.endMs));
  const [c, us] = await Promise.all([hireConfig(true), db.doc(`users/${uid}`).get()]);
  const u = us.data() ?? {};
  const open = await H.rentals().where("customerUid", "==", uid).where("state", "in", ["PENDING_OPERATOR", "AVAILABILITY_CONFIRMED", "QUOTED", "AWAITING_PAYMENT"]).limit(MAX_OPEN_REQUESTS + 1).get();
  if (open.size >= MAX_OPEN_REQUESTS) throw new HttpsError("resource-exhausted", `You have ${open.size} open hire requests. Finish or cancel one first.`);
  let corporate: Record<string, unknown> | null = null;
  if (d.corporateId) {
    const cid = idOf(d.corporateId, "company");
    const c = (await db.doc(`hireCorporates/${cid}`).get()).data();
    const isMember = c && (c.ownerUid === uid || (c.members ?? []).some((m: any) => m.uid === uid && m.active !== false));
    if (!isMember) throw new HttpsError("permission-denied", "You're not a member of this company account.");
    corporate = { id: cid, name: c!.name, bookerUid: uid, approval: null };
  }
  const id = newId("HR");
  const res = await db.runTransaction(async (tx) => {
    const vs = await tx.get(H.vehicle(vehicleId));
    const v = vs.data();
    if (!v) throw new HttpsError("not-found", "This vehicle isn't available for hire.");
    if (v.ownerUid === uid) throw new HttpsError("failed-precondition", "You can't hire your own vehicle.");
    const op = (await tx.get(H.operator(v.ownerUid))).data();
    const bad = bookableProblem(v, op, v.sub, c.countries[v.countryCode] === true, now()) ?? requestProblem({ startMs, endMs, unit }, v.rates ?? {}, c, now());
    if (bad) throw new HttpsError("failed-precondition", bad);
    if (d.chauffeur === true && v.chauffeur !== true) throw new HttpsError("failed-precondition", "This vehicle isn't offered with a chauffeur.");
    if (d.chauffeur !== true && v.selfDrive === false) throw new HttpsError("failed-precondition", "This vehicle is chauffeur-driven only.");
    if (d.delivery && v.delivery !== true) throw new HttpsError("failed-precondition", "This operator doesn't deliver this vehicle.");
    const { timeZone } = await localOf(v.countryCode);
    const days = daysBetween(startMs, endMs, timeZone);
    const snaps = await tx.getAll(...days.map((k) => H.day(vehicleId, k)));
    if (snaps.some((s) => s.exists)) throw new HttpsError("already-exists", "Those dates are no longer available. Choose other dates.", { busy: snaps.filter((s) => s.exists).map((s) => s.id) });
    days.forEach((k) => tx.create(H.day(vehicleId, k), { rentalId: id, atMs: now() }));
    tx.update(vs.ref, { busyDays: FieldValue.arrayUnion(...days), updatedAtMs: now() });
    const estimateMinor = unitsFor(startMs, endMs, unit) * Number(v.rates[unit]);
    const t = now();
    const deadlineMs = t + c.confirmHours * 3_600_000;
    tx.create(H.rental(id), {
      state: "PENDING_OPERATOR", vehicleId, vehicleTitle: `${v.year} ${v.make} ${v.model}`, coverUrl: publicUrl(v.photos?.[0]?.path), categoryId: v.categoryId, categoryName: v.categoryName ?? null,
      operatorUid: v.ownerUid, operatorName: op?.businessName || op?.contactName || "Operator", operatorPhone: op?.phone ?? null,
      customerUid: uid, customerName: String(u.fullName ?? "Customer"), customerPhone: String(u.msisdn ?? ""), countryCode: v.countryCode, currency: v.currency, timeZone,
      startMs, endMs, unit, days, chauffeur: d.chauffeur === true, delivery: d.delivery ? { address: text(d.delivery.address, 200) } : null, note: text(d.note ?? "", 500) || null,
      estimateMinor, rates: v.rates, depositDefaultMinor: v.depositMinor ?? 0, deadlineMs, confirmByMs: deadlineMs, quote: null, quoteVersion: 0, payment: null, corporate,
      createdAtMs: t, updatedAtMs: t,
    });
    timeline(tx, id, "REQUESTED", uid);
    return { v, deadlineMs, estimateMinor };
  });
  await notify(res.v.ownerUid, "New car hire request", `${res.v.make} ${res.v.model}: confirm within ${c.confirmHours} hours or it's released.`, "HIRE", link(id)).catch(() => undefined);
  return { id, state: "PENDING_OPERATOR", confirmByMs: res.deadlineMs, estimateMinor: res.estimateMinor,
    message: `Request sent. The operator has ${c.confirmHours} hours to confirm and send the full quotation. The dates are held for you until then.` };
});

/* ------------------------------------------------------------------ operator: confirm, decline, quote */

async function operatorRental(uid: string, id: string, tx?: Transaction) {
  const ref = H.rental(id);
  const s = tx ? await tx.get(ref) : await ref.get();
  const r = s.data();
  if (!r) throw new HttpsError("not-found", "Booking not found.");
  if (r.operatorUid !== uid) await actingOperator(uid, "requests", r.operatorUid); // staff with the requests permission
  return { ref, r };
}

export const hire_respond = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.id, "booking");
  const action = String(req.data?.action ?? "");
  if (!["confirm", "decline"].includes(action)) throw new HttpsError("invalid-argument", "Confirm or decline.");
  const out = await db.runTransaction(async (tx) => {
    const { ref, r } = await operatorRental(uid, id, tx);
    if (r.state !== "PENDING_OPERATOR") throw new HttpsError("failed-precondition", `This booking is ${BOOKING_LABEL[r.state as BookingState].toLowerCase()}.`);
    if (now() > r.confirmByMs) throw new HttpsError("deadline-exceeded", "The time to confirm has passed and the request was released.");
    if (action === "confirm") { move(tx, ref, r, "AVAILABILITY_CONFIRMED", uid, { confirmedAtMs: now() }); return r; }
    const release = await releaseDays(tx, r, id);
    move(tx, ref, r, "CANCELLED", uid, { cancel: { by: "operator", reason: text(req.data?.reason ?? "Not available", 200), atMs: now() }, deadlineMs: null });
    release();
    return r;
  });
  if (action === "confirm") await notify(out.customerUid, "Your car is available", `${out.vehicleTitle}: the operator confirmed. The quotation follows.`, "HIRE", link(id)).catch(() => undefined);
  else await notify(out.customerUid, "Car hire request declined", `${out.vehicleTitle} isn't available for those dates. Nothing was charged.`, "HIRE", link(id)).catch(() => undefined);
  return { state: action === "confirm" ? "AVAILABILITY_CONFIRMED" : "CANCELLED" };
});

/** Issue (or revise) the quotation. Totals, booking fee and commission come from the server, never the client. */
export const hire_quote = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.id, "booking");
  const input = (req.data?.quote ?? {}) as QuoteInput;
  const c = await hireConfig();
  const r0 = (await operatorRental(uid, id)).r;
  const [fee, com] = await Promise.all([policyFor(r0.corporate ? "corporate_booking_fee" : "booking_fee", r0.countryCode, r0.currency, r0.categoryId, null, now(), true)
      .then(async (p) => p ?? (r0.corporate ? policyFor("booking_fee", r0.countryCode, r0.currency, r0.categoryId, null, now(), true) : null)),
    policyFor("rental_commission", r0.countryCode, r0.currency, r0.categoryId, r0.unit, now(), true)]);
  const out = await db.runTransaction(async (tx) => {
    const { ref, r } = await operatorRental(uid, id, tx);
    if (!["PENDING_OPERATOR", "AVAILABILITY_CONFIRMED", "QUOTED"].includes(r.state)) throw new HttpsError("failed-precondition", "This booking can't be quoted now.");
    if (r.state !== "QUOTED" && now() > r.confirmByMs) throw new HttpsError("deadline-exceeded", "The time to respond has passed and the request was released.");
    const v = (await tx.get(H.vehicle(r.vehicleId))).data() ?? {};
    const q = buildQuote({ startMs: r.startMs, endMs: r.endMs, unit: r.unit }, r.rates ?? v.rates ?? {}, { ...input, depositMinor: input.depositMinor ?? v.depositMinor ?? 0,
      mileageKmPerDay: input.mileageKmPerDay ?? v.mileageKmPerDay ?? null, chauffeurMinor: r.chauffeur ? input.chauffeurMinor : 0, deliveryMinor: r.delivery ? input.deliveryMinor : 0 }, fee, com);
    if (typeof q === "string") throw new HttpsError("invalid-argument", q);
    const version = (r.quoteVersion ?? 0) + 1;
    const deadlineMs = now() + c.quoteHours * 3_600_000;
    move(tx, ref, r, "QUOTED", uid, { quote: { ...q, version, issuedAtMs: now(), validUntilMs: deadlineMs }, quoteVersion: version, quotedAtMs: now(), confirmedAtMs: r.confirmedAtMs ?? now(), deadlineMs });
    return { r, q, version };
  });
  await notify(out.r.customerUid, out.version > 1 ? "Updated car hire quotation" : "Your car hire quotation", `${out.r.vehicleTitle}: ${money(out.q.payableMinor, out.r.currency)} to pay. Review and accept.`, "HIRE", link(id)).catch(() => undefined);
  return { state: "QUOTED", quote: out.q, version: out.version };
});

/* ------------------------------------------------------------------ customer: accept, pay, cancel */

async function customerRental(uid: string, id: string, tx: Transaction, walkInOperatorOk = false) {
  const ref = H.rental(id);
  const r = (await tx.get(ref)).data();
  if (!r) throw new HttpsError("not-found", "Booking not found.");
  if (r.customerUid !== uid) {
    // walk-in: the operator (or their staff) completes the customer's steps at the counter
    if (!walkInOperatorOk || !r.walkIn) throw new HttpsError("not-found", "Booking not found.");
    if (r.operatorUid !== uid) await actingOperator(uid, "requests", r.operatorUid);
  }
  return { ref, r };
}

export const hire_accept = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.id, "booking");
  const version = Math.round(Number(req.data?.version));
  const c = await hireConfig();
  const pre = (await H.rental(id).get()).data();
  let approval: Record<string, unknown> | null = null;
  if (pre?.corporate && pre.quote) {
    const { memberSpend, needsApproval } = await import("./corporate");
    const corp = (await db.doc(`hireCorporates/${pre.corporate.id}`).get()).data() ?? {};
    const me = (corp.members ?? []).find((m: any) => m.uid === uid);
    const reason = corp.ownerUid === uid ? null : needsApproval(pre.quote.payableMinor, corp.approvalAboveMinor ?? null, me?.limitMinor ?? null, await memberSpend(pre.corporate.id, uid));
    if (reason) approval = { status: "PENDING", reason, atMs: now() };
  }
  const out = await db.runTransaction(async (tx) => {
    const { ref, r } = await customerRental(uid, id, tx);
    if (r.state !== "QUOTED") throw new HttpsError("failed-precondition", "There's no quotation to accept.");
    if (r.quoteVersion !== version) throw new HttpsError("failed-precondition", "The operator updated the quotation. Review the new one.", { version: r.quoteVersion });
    if (now() > r.quote.validUntilMs) throw new HttpsError("deadline-exceeded", "This quotation has expired.");
    if (now() >= r.startMs - 15 * 60_000) throw new HttpsError("deadline-exceeded", "The hire start time is too close. Ask the operator for new dates.");
    const deadlineMs = Math.min(now() + c.payHours * 3_600_000, r.startMs);
    move(tx, ref, r, "AWAITING_PAYMENT", uid, { acceptedAtMs: now(), acceptedVersion: version, deadlineMs, payByMs: deadlineMs, ...(approval ? { "corporate.approval": approval } : {}) });
    return { r, deadlineMs };
  });
  await notify(out.r.operatorUid, "Quotation accepted", `${out.r.vehicleTitle}: the customer accepted and is paying.`, "HIRE", link(id)).catch(() => undefined);
  if (approval) {
    const corp = (await db.doc(`hireCorporates/${out.r.corporate.id}`).get()).data() ?? {};
    for (const m of [{ uid: corp.ownerUid, role: "admin" }, ...(corp.members ?? [])].filter((m: any) => ["admin", "approver"].includes(m.role) && m.uid !== uid))
      await notify(m.uid, "Car hire needs your approval", `${out.r.customerName}: ${out.r.vehicleTitle}, ${money(out.r.quote.payableMinor, out.r.currency)} (${approval.reason}).`, "HIRE", link(id)).catch(() => undefined);
  }
  return { state: "AWAITING_PAYMENT", payByMs: out.deadlineMs, approval };
});

/** Pay the accepted quotation (`SELO-HRP-<id>-<n>`). Online booking payments are switched on per country. */
export const hire_pay = onCall(PAY, async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.id, "booking");
  const c = await hireConfig(true);
  const res = await db.runTransaction(async (tx) => {
    const { ref, r } = await customerRental(uid, id, tx, true);
    if (r.state === "PAYMENT_CONFIRMED" || PROTECTED.includes(r.state)) return { state: "PAID" as const, r };
    if (r.state !== "AWAITING_PAYMENT") throw new HttpsError("failed-precondition", "Accept the quotation first.");
    if (c.bookingPayments[r.countryCode] !== true) throw new HttpsError("failed-precondition", "Online payment for car hire isn't open in this country yet. Your booking stays reserved until the payment deadline.");
    if (now() > r.payByMs) throw new HttpsError("deadline-exceeded", "The time to pay has passed.");
    if (r.corporate?.approval?.status === "PENDING") throw new HttpsError("failed-precondition", "Waiting for your company to approve this booking.");
    const p = r.payment ?? {};
    if (p.status === "PENDING" && now() - (p.startedAtMs ?? 0) < 10 * 60_000) return { state: "PENDING" as const, r };
    const attempt = (p.attempts ?? 0) + 1;
    if (attempt > 20) throw new HttpsError("resource-exhausted", "Too many payment attempts. Contact support.");
    const msisdn = String(req.data?.msisdn ?? r.customerPhone);
    const ref2 = `SELO-HRP-${id}-${attempt}`;
    tx.update(ref, { payment: { status: "PENDING", attempts: attempt, pendingRef: ref2, amountMinor: r.quote.payableMinor, msisdn, startedAtMs: now(), refs: [...(p.refs ?? []), ref2] }, updatedAtMs: now() });
    return { state: "START" as const, r, ref: ref2, msisdn };
  });
  const r = res.r;
  if (res.state === "PAID") return { status: "PAID" };
  if (res.state === "PENDING") return { status: "PAYMENT_PENDING", message: `Approve ${money(r.quote.payableMinor, r.currency)} on your phone.` };
  const x = await lipila.collect(res.ref, r.quote.payableMinor, res.msisdn, `SeloNaChipa car hire ${id}`, r.currency).catch(() => ({ ok: false, status: 0 }));
  if (!x.ok) {
    await H.rental(id).update({ "payment.status": "FAILED", "payment.pendingRef": null, updatedAtMs: now() });
    throw new HttpsError("unavailable", `${operatorLabel(res.msisdn)} couldn't start the payment. Nothing was charged.`);
  }
  return { status: "PAYMENT_PENDING", message: `Approve ${money(r.quote.payableMinor, r.currency)} on ${res.msisdn}.` };
});

/** Provider callback for SELO-HRP-… Applies a payment once; a payment for a booking that's no longer payable goes to finance review. */
export async function onHireBookingPayment(reference: string, ok: boolean, status: string, message?: string) {
  const m = /^SELO-HRP-(HR[A-Z0-9]{10})-(\d{1,3})$/.exec(reference);
  if (!m) { logger.warn("hire payment: unknown reference", { reference }); return; }
  const id = m[1];
  const out = await db.runTransaction(async (tx) => {
    const ref = H.rental(id);
    const r = (await tx.get(ref)).data();
    if (!r) return null;
    const p = r.payment ?? {};
    if (!(p.refs ?? []).includes(reference)) return null;
    if (!ok) {
      if (p.status === "PENDING" && p.pendingRef === reference) { tx.update(ref, { "payment.status": "FAILED", "payment.pendingRef": null, "payment.failure": String(message || status).slice(0, 120), updatedAtMs: now() }); return { kind: "failed" as const, r }; }
      return null;
    }
    if (p.paidRef) {
      if (p.paidRef === reference) return null; // duplicate callback
      const ex = H.exception(reference);
      if (!(await tx.get(ex)).exists) tx.create(ex, { rentalId: id, reason: "second payment for a paid booking", amountMinor: p.amountMinor, currency: r.currency, customerUid: r.customerUid, status: "OPEN", atMs: now() });
      return { kind: "exception" as const, r };
    }
    if (r.state !== "AWAITING_PAYMENT") {
      const ex = H.exception(reference);
      if (!(await tx.get(ex)).exists) tx.create(ex, { rentalId: id, reason: `payment arrived while booking was ${r.state}`, amountMinor: p.amountMinor, currency: r.currency, customerUid: r.customerUid, status: "OPEN", atMs: now() });
      tx.update(ref, { "payment.lateRef": reference, updatedAtMs: now() });
      return { kind: "exception" as const, r };
    }
    const q = r.quote;
    move(tx, ref, r, "PAYMENT_CONFIRMED", "payment", { payment: { ...p, status: "PAID", paidRef: reference, pendingRef: null, paidMinor: q.payableMinor, paidAtMs: now() }, deadlineMs: null });
    const held = (leg: "rental_payment" | "booking_fee" | "security_deposit", amount: number) => amount > 0 && writeLedger(tx, { kind: "hire", orderId: id, type: "HELD", leg, amountNgwee: amount, party: "escrow", partyUid: r.customerUid, ref: reference });
    held("rental_payment", q.rentalTotalMinor); held("booking_fee", q.bookingFeeMinor); held("security_deposit", q.depositMinor);
    postJournal(tx, { key: `hrp_${reference}`, category: "rental_payment", currency: r.currency, ref: reference, meta: { rentalId: id, operatorUid: r.operatorUid, customerUid: r.customerUid },
      lines: [{ account: "asset:payments_clearing", debitMinor: q.payableMinor }, { account: "liability:escrow:hire", creditMinor: q.rentalTotalMinor + q.bookingFeeMinor },
        { account: "liability:deposits_held", creditMinor: q.depositMinor }] });
    return { kind: "paid" as const, r };
  });
  if (!out) return;
  const r = out.r;
  if (out.kind === "failed") await notify(r.customerUid, "Car hire payment didn't go through", "Nothing was charged. Open the booking to try again.", "HIRE", link(id)).catch(() => undefined);
  else if (out.kind === "paid") {
    await notify(r.customerUid, "Car hire paid", `${r.vehicleTitle} is booked. SeloNaChipa holds the payment until the hire is complete.`, "HIRE", link(id)).catch(() => undefined);
    await notify(r.operatorUid, "Booking paid", `${r.vehicleTitle}: paid by ${r.customerName}. The money is held until the hire is complete.`, "HIRE", link(id)).catch(() => undefined);
  } else logger.error("hire payment exception", { reference, rentalId: id, state: r.state });
}

/** Customer cancels before paying (no charge). Paid bookings are handled through support until Phase 2. */
export const hire_cancel = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.id, "booking");
  const out = await db.runTransaction(async (tx) => {
    const { ref, r } = await customerRental(uid, id, tx, true);
    if (r.state === "CANCELLED") return r;
    if (!["PENDING_OPERATOR", "AVAILABILITY_CONFIRMED", "QUOTED", "AWAITING_PAYMENT"].includes(r.state)) throw new HttpsError("failed-precondition", "This booking is paid. Contact support to change or cancel it.");
    if (r.payment?.status === "PENDING" && now() - (r.payment.startedAtMs ?? 0) < 10 * 60_000) throw new HttpsError("failed-precondition", "A payment is in progress. Wait a few minutes, then try again.");
    const release = await releaseDays(tx, r, id);
    move(tx, ref, r, "CANCELLED", uid, { cancel: { by: "customer", reason: text(req.data?.reason ?? "Cancelled by customer", 200), atMs: now() }, deadlineMs: null });
    release();
    return r;
  });
  if (out.state !== "CANCELLED") await notify(out.operatorUid, "Car hire request cancelled", `${out.vehicleTitle}: the customer cancelled. The dates are free again.`, "HIRE", link(id)).catch(() => undefined);
  return { state: "CANCELLED" };
});

/* ------------------------------------------------------------------ lists */

export const hire_bookings = onCall(async (req) => {
  const { uid } = requireUser(req);
  const as = req.data?.as === "operator" ? "operator" : "customer";
  const staff = as === "operator" ? (await db.doc(`hireStaff/${uid}`).get()).data() : null;
  const who = staff?.active === true ? staff.operatorUid : uid;
  const s = await H.rentals().where(as === "operator" ? "operatorUid" : "customerUid", "==", who).orderBy("createdAtMs", "desc").limit(100).get();
  return { bookings: s.docs.map((d) => rentalView(d.id, d.data(), as)) };
});
export const hire_booking = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.id, "booking");
  const s = await H.rental(id).get();
  const r = s.data();
  if (!r) throw new HttpsError("not-found", "Booking not found.");
  let operatorSide = r.operatorUid === uid;
  if (r.customerUid !== uid && !operatorSide) { const st = (await db.doc(`hireStaff/${uid}`).get()).data(); if (st?.active === true && st.operatorUid === r.operatorUid) operatorSide = true; else throw new HttpsError("not-found", "Booking not found."); }
  const tl = await s.ref.collection("timeline").orderBy("atMs").limit(100).get();
  return { booking: { ...rentalView(id, r, operatorSide ? "operator" : "customer"), viewerIsOperator: operatorSide, feeNote: operatorSide ? await hireFeeNote(r.countryCode, r.categoryId, r.unit) : null }, timeline: tl.docs.map((d) => ({ event: d.get("event"), atMs: d.get("atMs"), reason: d.get("reason") ?? null })) };
});

/* ------------------------------------------------------------------ expiry */

/** Release requests the operator didn't answer, quotations not accepted in time and bookings not paid in time. */
export async function expireHire(nowMs = now()) {
  let n = 0;
  for (const state of ["PENDING_OPERATOR", "AVAILABILITY_CONFIRMED", "QUOTED", "AWAITING_PAYMENT"] as const) {
    const s = await H.rentals().where("state", "==", state).where("deadlineMs", "<", nowMs).limit(200).get();
    for (const d of s.docs) {
      const done = await db.runTransaction(async (tx) => {
        const r = (await tx.get(d.ref)).data();
        if (!r || r.state !== state || !(r.deadlineMs < nowMs)) return null;
        if (r.payment?.status === "PENDING" && nowMs - (r.payment.startedAtMs ?? 0) < 15 * 60_000) return null; // a payment may still land
        const release = await releaseDays(tx, r, d.id);
        const reason = state === "QUOTED" ? "The quotation expired" : state === "AWAITING_PAYMENT" ? "Not paid in time" : "The operator didn't confirm in time";
        move(tx, d.ref, r, "CANCELLED", "system", { cancel: { by: "system", reason, atMs: nowMs }, deadlineMs: null });
        release();
        return { r, reason };
      }).catch((e) => { logger.error("hire expiry failed", { id: d.id, e: String(e) }); return null; });
      if (!done) continue;
      n++;
      await notify(done.r.customerUid, "Car hire request closed", `${done.r.vehicleTitle}: ${done.reason.toLowerCase()}. Nothing was charged.`, "HIRE", link(d.id)).catch(() => undefined);
      await notify(done.r.operatorUid, "Car hire request closed", `${done.r.vehicleTitle}: ${done.reason.toLowerCase()}. The dates are free again.`, "HIRE", link(d.id)).catch(() => undefined);
    }
  }
  return n;
}

/** Subscription reminders (3 days before expiry) and status after expiry. */
export async function sweepSubscriptions(nowMs = now()) {
  const c = await hireConfig(true);
  const soon = await H.vehicles().where("sub.status", "==", "ACTIVE").where("sub.untilMs", "<", nowMs + 3 * 86_400_000).limit(300).get();
  let n = 0;
  for (const d of soon.docs) {
    const v = d.data();
    const until = Number(v.sub.untilMs);
    if (until > nowMs) {
      if (v.sub.remindedFor === until) continue;
      await d.ref.update({ "sub.remindedFor": until });
      await notify(v.ownerUid, "Car hire listing renews soon", `${v.make} ${v.model}: renew before ${new Date(until).toISOString().slice(0, 10)} to keep taking bookings.`, "HIRE", "selo://hire/fleet").catch(() => undefined);
    } else {
      const status = nowMs < until + c.graceDays * 86_400_000 ? "GRACE" : "EXPIRED";
      await d.ref.update({ "sub.status": status, updatedAtMs: nowMs });
      if (status === "GRACE") await notify(v.ownerUid, "Car hire listing expired", `${v.make} ${v.model} no longer takes new bookings. Renew to list it again; existing bookings aren't affected.`, "HIRE", "selo://hire/fleet").catch(() => undefined);
      n++;
    }
  }
  const grace = await H.vehicles().where("sub.status", "==", "GRACE").where("sub.untilMs", "<", nowMs - c.graceDays * 86_400_000).limit(300).get();
  for (const d of grace.docs) { await d.ref.update({ "sub.status": "EXPIRED", updatedAtMs: nowMs }); n++; }
  return n;
}

export const scheduled_hireDaily = onSchedule({ schedule: "every day 06:10", timeZone: "Africa/Lusaka", timeoutSeconds: 540 }, async () => {
  await (await import("./fleet")).complianceSweep();
});

export const scheduled_hire = onSchedule({ schedule: "every 15 minutes", timeoutSeconds: 300, secrets: [...SMS_SECRETS, LIPILA_API_KEY] }, async () => {
  await expireHire();
  await sweepSubscriptions();
  await (await import("./ops")).hireOpsTick();
  await (await import("./tracking")).purgeTracks();
});
