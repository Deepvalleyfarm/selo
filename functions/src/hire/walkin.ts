/**
 * Car hire at the counter: the operator (or staff with the requests permission) books a walk-in customer from their
 * dashboard. The vehicle must be bookable (approved, operator verified, subscription paid, no compliance hold) and the
 * dates free (same day locks as online bookings). The quotation is built on the server and accepted in person; the
 * operator then sends a mobile money payment request to the customer's phone. From there the normal flow applies
 * (driver details, agreement, inspections, settlement); the operator completes the customer's steps in person
 * (`forCustomer: true`), each recorded as done in person.
 *
 * Documents: quotation, invoice and receipt PDFs for any booking (online or walk-in), numbered from the booking id.
 */
import { createHash } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import { HttpsError } from "firebase-functions/v2/https";
import { onCall } from "../activity";
import { db } from "../config";
import { normaliseMsisdn } from "../domain";
import { requireUser } from "../util";
import { bookableProblem, buildQuote, daysBetween, RENTAL_UNITS, unitsFor, type Quote, type QuoteInput, type RentalUnit } from "./model";
import { textPdf } from "./pdf";
import { H, actingOperator, hireConfig, idOf, localOf, money, newId, now, policyFor, publicUrl, requireVerifiedOperator, text, timeline } from "./store";

export const hire_walkIn = onCall(async (req) => {
  const { uid } = requireUser(req);
  const d = req.data ?? {};
  const vehicleId = idOf(d.vehicleId, "vehicle");
  const v0 = (await H.vehicle(vehicleId).get()).data();
  if (!v0) throw new HttpsError("not-found", "Vehicle not found.");
  const { opUid } = await actingOperator(uid, "requests", v0.ownerUid === uid ? undefined : v0.ownerUid);
  if (v0.ownerUid !== opUid) throw new HttpsError("not-found", "Vehicle not found.");
  await requireVerifiedOperator(opUid);
  const name = text(d.customerName, 80);
  const phone = normaliseMsisdn(d.customerPhone);
  if (name.length < 2 || !phone) throw new HttpsError("invalid-argument", "Enter the customer's name and mobile money number.");
  const unit = String(d.unit ?? "DAY") as RentalUnit;
  if (!(RENTAL_UNITS as readonly string[]).includes(unit) || !v0.rates?.[unit]) throw new HttpsError("invalid-argument", "This vehicle has no rate for that rental type.");
  const startMs = Math.round(Number(d.startMs)), endMs = Math.round(Number(d.endMs));
  const t0 = now();
  const c = await hireConfig(true);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs || startMs < t0 - 30 * 60_000) throw new HttpsError("invalid-argument", "Choose when the hire starts (now or later) and ends.");
  if (endMs - startMs > c.maxDays * 86_400_000) throw new HttpsError("invalid-argument", `A single booking can be up to ${c.maxDays} days.`);
  const [fee, com] = await Promise.all([policyFor("booking_fee", v0.countryCode, v0.currency, v0.categoryId, null, t0, true), policyFor("rental_commission", v0.countryCode, v0.currency, v0.categoryId, unit, t0, true)]);
  const chauffeur = d.chauffeur === true;
  const input = (d.quote ?? {}) as QuoteInput;
  const q = buildQuote({ startMs, endMs, unit }, v0.rates, { ...input, depositMinor: input.depositMinor ?? v0.depositMinor ?? 0, mileageKmPerDay: input.mileageKmPerDay ?? v0.mileageKmPerDay ?? null,
    chauffeurMinor: chauffeur ? input.chauffeurMinor : 0, deliveryMinor: 0 }, fee, com);
  if (typeof q === "string") throw new HttpsError("invalid-argument", q);
  const registered = await db.collection("users").where("msisdn", "==", phone).limit(1).get();
  const customerUid = registered.empty ? `walkin_${createHash("sha256").update(phone).digest("hex").slice(0, 20)}` : registered.docs[0].id;
  if (customerUid === opUid) throw new HttpsError("invalid-argument", "That's your own number.");
  const id = newId("HR");
  const { timeZone } = await localOf(v0.countryCode);
  const res = await db.runTransaction(async (tx) => {
    const vs = await tx.get(H.vehicle(vehicleId)); const v = vs.data()!;
    const op = (await tx.get(H.operator(opUid))).data();
    const bad = bookableProblem(v, op, v.sub, c.countries[v.countryCode] === true, t0);
    if (bad) throw new HttpsError("failed-precondition", bad);
    if (chauffeur && v.chauffeur !== true) throw new HttpsError("failed-precondition", "This vehicle isn't offered with a chauffeur.");
    const days = daysBetween(startMs, endMs, timeZone);
    const snaps = await tx.getAll(...days.map((k) => H.day(vehicleId, k)));
    if (snaps.some((s) => s.exists)) throw new HttpsError("already-exists", "Those dates are already booked.", { busy: snaps.filter((s) => s.exists).map((s) => s.id) });
    days.forEach((k) => tx.create(H.day(vehicleId, k), { rentalId: id, atMs: t0 }));
    tx.update(vs.ref, { busyDays: FieldValue.arrayUnion(...days), updatedAtMs: t0 });
    const payBy = Math.max(t0 + 60 * 60_000, Math.min(t0 + c.payHours * 3_600_000, endMs));
    tx.create(H.rental(id), {
      state: "AWAITING_PAYMENT", vehicleId, vehicleTitle: `${v.year} ${v.make} ${v.model}`, coverUrl: publicUrl(v.photos?.[0]?.path), categoryId: v.categoryId, categoryName: v.categoryName ?? null,
      operatorUid: opUid, operatorName: op?.businessName || op?.contactName || "Operator", operatorPhone: op?.phone ?? null,
      customerUid, customerName: name, customerPhone: phone, walkIn: { name, phone, registered: !registered.empty, createdBy: uid, atMs: t0 },
      countryCode: v.countryCode, currency: v.currency, timeZone, startMs, endMs, unit, days, chauffeur, delivery: null, note: text(d.note ?? "", 500) || null,
      estimateMinor: unitsFor(startMs, endMs, unit) * Number(v.rates[unit]), rates: v.rates, quote: { ...q, version: 1, issuedAtMs: t0, validUntilMs: payBy }, quoteVersion: 1,
      acceptedVersion: 1, acceptedAtMs: t0, acceptedInPersonBy: uid, payment: null, deadlineMs: payBy, payByMs: payBy, confirmByMs: t0, createdAtMs: t0, updatedAtMs: t0,
    });
    timeline(tx, id, "WALK_IN_BOOKED", uid); timeline(tx, id, "QUOTED", uid); timeline(tx, id, "ACCEPTED_IN_PERSON", uid);
    return { payBy };
  });
  return { id, state: "AWAITING_PAYMENT", quote: q, payByMs: res.payBy, message: `Booked. Send the payment request to ${phone} (${money(q.payableMinor, v0.currency)}).` };
});

/* ------------------------------------------------------------------ documents */

async function partyOf(uid: string, r: any) {
  if (r.customerUid === uid || r.operatorUid === uid) return;
  const st = (await db.doc(`hireStaff/${uid}`).get()).data();
  if (st?.active === true && st.operatorUid === r.operatorUid) return;
  throw new HttpsError("not-found", "Booking not found.");
}

/** Quotation (any time after quoting), invoice (once accepted) or receipt (once paid), as a PDF link valid for an hour. */
export const hire_document = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.id, "booking");
  const kind = String(req.data?.kind ?? "") as "quotation" | "invoice" | "receipt";
  if (!["quotation", "invoice", "receipt"].includes(kind)) throw new HttpsError("invalid-argument", "Choose quotation, invoice or receipt.");
  const r = (await H.rental(id).get()).data();
  if (!r) throw new HttpsError("not-found", "Booking not found.");
  await partyOf(uid, r);
  const q = r.quote as Quote | null;
  if (!q) throw new HttpsError("failed-precondition", "There's no quotation yet.");
  if (kind === "invoice" && !r.acceptedVersion) throw new HttpsError("failed-precondition", "The invoice is issued once the quotation is accepted.");
  const paid = r.payment?.status === "PAID";
  if (kind === "receipt" && !paid) throw new HttpsError("failed-precondition", "The receipt is issued once the payment is confirmed.");
  const [op, v] = await Promise.all([H.operator(r.operatorUid).get(), H.vehicle(r.vehicleId).get()]);
  const m = (x: number) => money(x, r.currency);
  const fmt = (ms: number) => new Date(ms).toLocaleString("en-GB", { timeZone: r.timeZone ?? "Africa/Lusaka", dateStyle: "medium", timeStyle: "short" });
  const number = `${kind === "quotation" ? "QT" : kind === "invoice" ? "INV" : "RCT"}-${id}${kind === "quotation" ? `-v${q && (q as any).version ? (q as any).version : r.quoteVersion}` : ""}`;
  const lines = [`${q.units} × ${m(q.rateMinor)} (${String(q.unit).toLowerCase()}): ${m(q.baseMinor)}`, ...q.lines.map((l) => `${l.label}: ${m(l.amountMinor)}`),
    ...(q.discountMinor ? [`Discount: −${m(q.discountMinor)}`] : []), ...(q.taxMinor ? [`Tax (${q.taxPct}%): ${m(q.taxMinor)}`] : []), `Hire charges: ${m(q.rentalTotalMinor)}`,
    ...(q.bookingFeeMinor ? [`SeloNaChipa booking fee: ${m(q.bookingFeeMinor)}`] : []), ...(q.depositMinor ? [`Refundable security deposit: ${m(q.depositMinor)}`] : []), `TOTAL: ${m(q.payableMinor)}`];
  const sections = [
    { title: kind === "quotation" ? "Quotation" : kind === "invoice" ? "Tax invoice" : "Payment receipt", body: [`Number: ${number}`, `Date: ${fmt(now())}`, `Booking: ${id}`] },
    { title: "From", body: [String(op.get("businessName") || op.get("contactName") || r.operatorName), op.get("address") ? String(op.get("address")) : "", op.get("tpin") ? `TPIN ${op.get("tpin")}` : "", r.operatorPhone ?? ""].filter(Boolean) },
    { title: "To", body: [r.customerName, r.customerPhone ?? ""].filter(Boolean) },
    { title: "Hire", body: [`${r.vehicleTitle} (${v.get("registration") ?? ""})`, `From ${fmt(r.startMs)} to ${fmt(r.endMs)}${r.chauffeur ? " · with driver" : ""}`] },
    { title: "Charges", body: lines },
    ...(kind === "quotation" ? [{ title: "Validity", body: [`Valid until ${fmt((q as any).validUntilMs ?? r.deadlineMs ?? now())}. Prices from the operator's rates; SeloNaChipa fees from its published commercial terms.`] }] : []),
    ...(kind === "invoice" ? [{ title: "Payment", body: [paid ? `Paid on ${fmt(r.payment.paidAtMs)} (ref ${r.payment.paidRef}).` : `Due by ${fmt(r.payByMs ?? now())} by mobile money through SeloNaChipa.`, "Payment is held by SeloNaChipa until the hire is complete; the deposit is refundable."] }] : []),
    ...(kind === "receipt" ? [{ title: "Received", body: [`${m(r.payment.paidMinor ?? q.payableMinor)} by mobile money on ${fmt(r.payment.paidAtMs)}`, `Reference: ${r.payment.paidRef}`, "Held by SeloNaChipa until the hire is complete. The deposit is refundable after the return inspection."] }] : []),
  ];
  const pdf = textPdf(`SeloNaChipa car hire · ${sections[0].title}`, sections, number);
  const path = `hire-docs/${id}/${number}.pdf`;
  const f = getStorage().bucket().file(path);
  await f.save(pdf, { contentType: "application/pdf" });
  const [url] = await f.getSignedUrl({ action: "read", expires: now() + 60 * 60_000 }).catch(() => [null as unknown as string]);
  await H.rental(id).collection("documents").doc(number).set({ kind, number, path, by: uid, atMs: now() });
  return { number, url };
});
