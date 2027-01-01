/**
 * Automotive module — Phase 2 (transactions) and Phase 3 (escrow and delivery):
 * quotation with optional services and price lock, reservation with backend concurrency control, installment payments
 * capped per transaction (each its own mobile-money collection and reference, credited only on a verified provider
 * callback, idempotent, overpayment refunded), escrow lock, dealer-started handover with a 6-digit single-use code only
 * the buyer can see, explicit buyer acceptance, release on every condition, settlement to the dealer's Selo Ledger,
 * disputes that freeze the escrow, and refunds. Nothing here trusts a client for an amount, a status or a payment.
 */
import { expireCopy } from "../codeCopies";
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { FieldValue, type Transaction } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { logger } from "firebase-functions/v2";
import { onCall } from "../activity";
import { DELIVERY_CODE_SECRET, LIPILA_API_KEY, SMS_API_KEY, SMS_SECRETS, db } from "../config";
import { collectionFailureReason, network, operatorLabel } from "../domain";
import { disburse } from "../escrow";
import { writeLedger } from "../ledger";
import { isFailed, isSuccessful, lipila } from "../lipila";
import { codeSecret } from "../deliveryConfirmation";
import { hashCode } from "../parcel-rules";
import { audit, notify, requireUser } from "../util";
import {
  RELEASE_HELP, SERVICE_LABEL, buildQuote, canMove, countryCfg, isTrivialCode6, nextInstallment, nextPayment, planPayments, releaseProblems, settlement, splitInstallments, statusHelp, titleOf, txnLimit,
  vehicleStatusFor, type CountryAuto, type OrderStatus, type QuoteLine, type Service, DISPUTE_REASONS, DISPUTE_LABEL,
  type SaleTerms,
} from "./core";
import { dealerServiceRates, legacySaleTerms } from "./commission";
import { A, autoConfig, currencyFor, idOf, money, newOrderId, shortName, text, timeline } from "./store";
import { availableAgainAlert, orderSummary } from "./market";
import { sellerCutInTx, sellerFeeMode, type FeeMode } from "../payouts/withdrawalFees";

export const PAY = { secrets: [...SMS_SECRETS, LIPILA_API_KEY, SMS_API_KEY, DELIVERY_CODE_SECRET] };
const now = () => Date.now();
const PAYABLE: OrderStatus[] = ["RESERVED", "PART_PAID", "PAYMENT_OVERDUE"];
const ACTIVE: OrderStatus[] = ["RESERVED", "PART_PAID", "PAYMENT_OVERDUE", "FUNDED", "HANDOVER_STARTED", "ACCEPTED", "DISPUTED"];
const REF_RE = /^SELO-VEH-(VO[A-Z0-9]{8})-(\d{1,4})$/;
const PENDING_GRACE_MS = 10 * 60_000; // a new payment can't start while one this recent is awaiting approval

/** The checklist the buyer goes through before accepting (shown in the app and in the Buyer Protection Centre). */
export const HANDOVER_CHECKLIST = [
  { key: "vin", label: "VIN / chassis number matches the documents" },
  { key: "plate", label: "Number plate and registration book match" },
  { key: "mileage", label: "Odometer reading matches the listing" },
  { key: "condition", label: "Body, interior and tyres match the photos" },
  { key: "test_drive", label: "Test drive done: engine, gears, brakes, steering, A/C" },
  { key: "documents", label: "Original documents handed over (registration, import papers)" },
  { key: "keys", label: "All keys and agreed accessories received" },
  { key: "services", label: "Paid services delivered or their status explained" },
] as const;

/* ------------------------------------------------------------------ delivery code storage */

const codeKey = () => createHash("sha256").update(`${codeSecret()}|vehicle-handover-code`).digest();
export function seal(code: string) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", codeKey(), iv);
  const enc = Buffer.concat([c.update(code, "utf8"), c.final()]);
  return { enc: enc.toString("base64"), iv: iv.toString("base64"), tag: c.getAuthTag().toString("base64") };
}
export function unseal(s: { enc: string; iv: string; tag: string }): string | null {
  try {
    const d = createDecipheriv("aes-256-gcm", codeKey(), Buffer.from(s.iv, "base64"));
    d.setAuthTag(Buffer.from(s.tag, "base64"));
    return Buffer.concat([d.update(Buffer.from(s.enc, "base64")), d.final()]).toString("utf8");
  } catch { return null; }
}
export function newCode6(): string { for (;;) { const c = String(randomInt(0, 1_000_000)).padStart(6, "0"); if (!isTrivialCode6(c)) return c; } }
const codeHash = (orderId: string, code: string) => hashCode(codeSecret(), `vehicle:${orderId}`, code);
export function sameHash(a: string, b: string) { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); }

/* ------------------------------------------------------------------ helpers */

async function userOf(uid: string) { return (await db.doc(`users/${uid}`).get()).data() ?? {}; }
const cfgFor = async (cc: string) => countryCfg(await autoConfig(), cc);
function moveOrder(tx: Transaction, id: string, from: OrderStatus, to: OrderStatus, upd: Record<string, unknown>, by: string, event?: string, force = false) {
  if (from !== to && !force && !canMove(from, to)) throw new HttpsError("failed-precondition", `This order can't go from ${from} to ${to}.`);
  tx.update(A.order(id), { ...upd, status: to, updatedAtMs: now(), [`statusAt.${to}`]: now() });
  timeline(tx, id, event ?? to, by);
}
function setVehicle(tx: Transaction, vehicleId: string, status: OrderStatus, orderId: string) {
  const vs = vehicleStatusFor(status);
  if (!vs) return;
  const free = vs === "AVAILABLE";
  tx.update(A.vehicle(vehicleId), { status: vs, updatedAtMs: now(), reservation: free ? null : { orderId, status }, ...(vs === "SOLD" ? { soldAtMs: now() } : {}) });
}
async function loadOrder(id: string) {
  const s = await A.order(id).get();
  if (!s.exists) throw new HttpsError("not-found", "Order not found.");
  return s.data()!;
}
const isBuyer = (o: any, uid: string) => o.buyerUid === uid;
const isDealer = (o: any, uid: string) => o.dealerUid === uid;
const dl = (id: string) => `selo://cars/orders/${id}`;

/* ================================================================== quotation */

/**
 * The quotation: the vehicle price (the negotiated price while its lock lasts, else the listed price) plus the services
 * the buyer ticks, each on its own line, with who is paid for it. Also how many mobile-money payments it will take.
 */
export const auto_quote = onCall(async (req) => {
  const { uid } = requireUser(req);
  const vehicleId = idOf(req.data?.vehicleId, "vehicle");
  const selected = Array.isArray(req.data?.serviceIds) ? (req.data.serviceIds as unknown[]).map(String).slice(0, 20) : [];
  const msisdn = typeof req.data?.msisdn === "string" ? req.data.msisdn : null;
  const v = (await A.vehicle(vehicleId).get()).data();
  if (!v || v.status !== "AVAILABLE") throw new HttpsError("failed-precondition", v?.status === "RESERVED" ? "Another buyer is paying for this car right now. Save it and we'll tell you if it becomes available." : "This car isn't available.");
  if (v.dealerUid === uid) throw new HttpsError("failed-precondition", "You can't buy your own car.");
  const c = countryCfg(await autoConfig(true), v.countryCode);
  if (!c.enabled) throw new HttpsError("failed-precondition", "Car sales aren't open in this country yet.");
  const thread = (await A.thread(`${vehicleId}_${uid}`).get()).data();
  const negotiated = thread?.accepted && thread.accepted.lockedUntilMs > now() ? thread.accepted : null;
  const price = negotiated ? negotiated.amountMinor : v.priceMinor;
  const terms: SaleTerms = negotiated ? negotiated.fees ?? await legacySaleTerms(v.countryCode) : c;
  const q = buildQuote({ label: titleOf(v.specs), priceMinor: price }, (v.services ?? []) as Service[], selected);
  const limit = txnLimit(c, msisdn ? network(msisdn) : null);
  const plan = planPayments(q.totalMinor, limit);
  if (plan.length > c.maxInstallments) throw new HttpsError("failed-precondition", `This would take ${plan.length} payments; the most allowed is ${c.maxInstallments}. Contact the dealer.`);
  const ref = A.quote(`QT${Date.now().toString(36).toUpperCase()}${randomBytes(2).toString("hex").toUpperCase()}`);
  const lockedUntilMs = negotiated ? negotiated.lockedUntilMs : now() + c.quoteLockHours * 3_600_000;
  await ref.set({ vehicleId, buyerUid: uid, dealerUid: v.dealerUid, lines: q.lines, vehicleMinor: q.vehicleMinor, servicesMinor: q.servicesMinor, totalMinor: q.totalMinor,
    thirdPartyMinor: q.thirdPartyMinor, currency: v.currency, countryCode: v.countryCode, negotiated: !!negotiated, listPriceMinor: v.priceMinor, lockedUntilMs,
    // The seller's terms, kept for the life of the sale. An accepted offer keeps the ones it was accepted with.
    saleTerms: { commissionPct: terms.commissionPct, platformFeeMinor: terms.platformFeeMinor }, serviceCommissionPct: await dealerServiceRates(v.countryCode, v.currency), status: "OPEN", createdAtMs: now() });
  return { quoteId: ref.id, number: `QT-${new Date().getFullYear()}-${ref.id.slice(-5)}`, lines: q.lines.map((l) => ({ ...l, amountText: money(l.amountMinor, v.currency),
    payeeLabel: l.kind === "vehicle" ? v.dealerName : l.payee === "DEALER" ? `${v.dealerName} (dealer)` : `${l.provider || "Third-party provider"} (third party)` })),
    vehicleMinor: q.vehicleMinor, servicesMinor: q.servicesMinor, totalMinor: q.totalMinor, totalText: money(q.totalMinor, v.currency), currency: v.currency,
    negotiated: !!negotiated, lockedUntilMs, payments: plan.length, perPaymentMaxMinor: limit, perPaymentMaxText: money(limit, v.currency), plan,
    services: ((v.services ?? []) as Service[]).filter((s) => s.active).map((s) => ({ ...s, priceText: money(s.priceMinor, v.currency), kindLabel: SERVICE_LABEL[s.kind], selected: (s.mandatory && s.kind !== "delivery") || selected.includes(s.id) })),
    paymentsEnabled: c.paymentsEnabled, reservationHours: c.reservationHours,
    note: "Services are shown separately from the car price. Services from third parties are provided and issued by them, not by SeloNaChipa." };
});

/* ================================================================== reservation */

/**
 * Buy: turns a quotation into an order and reserves the car. The car document is read and changed in one transaction,
 * so two buyers can never reserve the same car. No money moves here.
 */
export const auto_buy = onCall(PAY, async (req) => {
  const { uid } = requireUser(req);
  const quoteId = idOf(req.data?.quoteId, "quotation");
  const u = await userOf(uid);
  const qs = (await A.quote(quoteId).get()).data();
  if (!qs || qs.buyerUid !== uid) throw new HttpsError("not-found", "Quotation not found.");
  if (qs.lockedUntilMs < now()) throw new HttpsError("failed-precondition", "This quotation has expired. Get a new one.");
  const c = await cfgFor(qs.countryCode);
  if (!c.enabled || !c.paymentsEnabled) throw new HttpsError("failed-precondition", "Buying cars with SeloNaChipa escrow isn't switched on in this country yet. You can still contact the dealer.");
  const id = newOrderId(), sale: SaleTerms = qs.saleTerms ?? await legacySaleTerms(qs.countryCode);
  const serviceRates = qs.serviceCommissionPct ?? c.serviceCommissionPct ?? {};
  const dealer = (await A.dealer(qs.dealerUid).get()).data();
  if (dealer?.status !== "VERIFIED") throw new HttpsError("failed-precondition", "This seller isn't verified, so the car can't be bought now.");
  await db.runTransaction(async (tx) => {
    const [vs, q2, mine] = await Promise.all([tx.get(A.vehicle(qs.vehicleId)), tx.get(A.quote(quoteId)),
      tx.get(A.orders().where("buyerUid", "==", uid).where("status", "in", ACTIVE).limit(20))]);
    const v = vs.data();
    if (q2.get("status") !== "OPEN") throw new HttpsError("failed-precondition", "This quotation was already used.");
    if (!v || v.status !== "AVAILABLE") throw new HttpsError("aborted", "Sorry — another buyer reserved this car a moment ago.");
    if (!qs.negotiated && v.priceMinor !== qs.vehicleMinor) throw new HttpsError("failed-precondition", "The price changed. Get a new quotation.");
    if (mine.size >= 3) throw new HttpsError("resource-exhausted", "You already have 3 car purchases in progress.");
    const limit = c.maxTxnMinor;
    const plan = planPayments(qs.totalMinor, limit);
    tx.create(A.order(id), {
      number: `VO-${id.slice(2)}`, vehicleId: qs.vehicleId, vehicleTitle: titleOf(v.specs), quoteId, dealerUid: qs.dealerUid, dealerName: v.dealerName,
      buyerUid: uid, buyerName: shortName(u.fullName), buyerMsisdn: u.msisdn ?? null, countryCode: qs.countryCode, currency: qs.currency,
      lines: qs.lines, vehicleMinor: qs.vehicleMinor, servicesMinor: qs.servicesMinor, thirdPartyMinor: qs.thirdPartyMinor, totalMinor: qs.totalMinor, negotiated: qs.negotiated,
      feeSnapshot: { commissionPct: sale.commissionPct, platformFeeMinor: sale.platformFeeMinor, serviceCommissionPct: serviceRates },
      receivedMinor: 0, refundedMinor: 0, paymentsConfirmed: 0, paySeq: 0, pendingRef: null, plannedPayments: plan.length, maxTxnMinor: limit,
      status: "RESERVED", escrowStatus: "NONE", reservationUntilMs: now() + c.reservationHours * 3_600_000, disputeOpen: false, hold: null,
      handoverStartedAtMs: null, acceptedAtMs: null, createdAtMs: now(), updatedAtMs: now(), statusAt: { RESERVED: now() },
    });
    tx.update(q2.ref, { status: "USED", orderId: id });
    tx.update(vs.ref, { status: "RESERVED", reservation: { orderId: id, status: "RESERVED", untilMs: now() + c.reservationHours * 3_600_000 }, updatedAtMs: now() });
    timeline(tx, id, "RESERVED", uid, { totalMinor: qs.totalMinor });
  });
  await notify(qs.dealerUid, "Car reserved", `${shortName(u.fullName)} reserved your ${(await A.order(id).get()).get("vehicleTitle")}. Payments go into Selo Escrow.`, "AUTO_RESERVED", dl(id)).catch(() => undefined);
  return { orderId: id, reservationHours: c.reservationHours };
});

/* ================================================================== installments */

/**
 * Start the next mobile-money payment. The amount is worked out here (the per-transaction limit for the wallet's network
 * or what's left, whichever is smaller); the app can ask for less but never more. One payment at a time.
 */
export const auto_pay = onCall(PAY, async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.orderId, "order");
  const o0 = await loadOrder(id);
  if (!isBuyer(o0, uid)) throw new HttpsError("not-found", "Order not found.");
  const { msisdnIn } = await import("../country/local");
  const msisdn = await msisdnIn(req.data?.msisdn ?? o0.buyerMsisdn, o0.countryCode);
  if (!msisdn) throw new HttpsError("invalid-argument", "Enter a valid mobile money number.");
  const c = await cfgFor(o0.countryCode);
  if (!c.paymentsEnabled) throw new HttpsError("failed-precondition", "Payments for cars are paused in this country. Nothing has been charged.");
  const limit = txnLimit(c, network(msisdn));
  const asked = req.data?.amountMinor !== undefined ? Math.round(Number(req.data.amountMinor)) : null;
  const { ref, amount } = await db.runTransaction(async (tx) => {
    const o = (await tx.get(A.order(id))).data()!;
    if (!PAYABLE.includes(o.status)) throw new HttpsError("failed-precondition", o.status === "FUNDED" ? "This car is fully paid." : "This order isn't taking payments.");
    if (o.hold) throw new HttpsError("failed-precondition", "This order is on hold. Contact support.");
    if (o.pendingRef) {
      const p = (await tx.get(A.payment(id, o.pendingRef))).data();
      if (p?.status === "PENDING" && now() - p.createdAtMs < PENDING_GRACE_MS) throw new HttpsError("failed-precondition", "Approve the payment on your phone first (or wait a few minutes if it didn't arrive).");
    }
    const next = nextInstallment(o.totalMinor, o.receivedMinor, limit);
    if (next <= 0) throw new HttpsError("failed-precondition", "Nothing left to pay.");
    const amt = nextPayment(o.totalMinor, o.receivedMinor, limit, asked);
    if (asked && asked > 0 && asked < Math.min(next, 10_000)) throw new HttpsError("invalid-argument", `The smallest payment is ${money(Math.min(next, 10_000), o.currency)}.`);
    const seq = Number(o.paySeq ?? 0) + 1;
    if (seq > 999) throw new HttpsError("resource-exhausted", "Too many payment attempts on this order. Contact support.");
    const ref = `SELO-VEH-${id}-${seq}`;
    tx.create(A.payment(id, ref), { kind: "vehicle", ref, seq, orderId: id, amountMinor: amt, msisdn, network: network(msisdn), status: "PENDING", currency: o.currency, createdAtMs: now(), by: uid });
    tx.update(A.order(id), { paySeq: seq, pendingRef: ref, walletMsisdn: msisdn, updatedAtMs: now() });
    timeline(tx, id, "PAYMENT_STARTED", uid, { ref, amountMinor: amt });
    return { ref, amount: amt };
  });
  const r = await lipila.collect(ref, amount, msisdn, `SeloNaChipa car ${o0.number}`, o0.currency).catch(() => ({ ok: false, status: 0 }));
  if (!r.ok) {
    await db.runTransaction(async (tx) => {
      const o = (await tx.get(A.order(id))).data()!; const p = (await tx.get(A.payment(id, ref))).data();
      if (p?.status === "PENDING") tx.update(A.payment(id, ref), { status: "FAILED", failure: "not_started", failedAtMs: now() });
      if (o.pendingRef === ref) tx.update(A.order(id), { pendingRef: null });
    });
    throw new HttpsError("unavailable", `${operatorLabel(msisdn)} couldn't start the payment. Nothing was charged. Try again or use another number.`);
  }
  return { ref, amountMinor: amount, amountText: money(amount, o0.currency), seq: Number(ref.split("-").pop()), message: `Approve ${money(amount, o0.currency)} on ${msisdn}.` };
});

/**
 * Provider callback for SELO-VEH-… (verified webhook → processLipilaEvent). Credits a payment once: a repeated or late
 * callback finds the payment already CONFIRMED and does nothing; money arriving after the order closed, or more than
 * the balance, is refunded to the wallet it came from.
 */
export async function onVehiclePayment(reference: string, ok: boolean, status: string, message?: string) {
  const m = REF_RE.exec(reference);
  if (!m) { logger.warn("vehicle payment: unknown reference", { reference }); return; }
  const id = m[1];
  if (!ok) {
    const failed = await db.runTransaction(async (tx) => {
      const [os, ps] = await Promise.all([tx.get(A.order(id)), tx.get(A.payment(id, reference))]);
      const p = ps.data();
      if (!p || !["PENDING", "TIMEOUT"].includes(p.status)) return null;
      tx.update(ps.ref, { status: "FAILED", failure: String(status).slice(0, 40), failedAtMs: now() });
      if (os.get("pendingRef") === reference) tx.update(os.ref, { pendingRef: null });
      timeline(tx, id, "PAYMENT_FAILED", "provider", { ref: reference });
      return { buyer: os.get("buyerUid"), msisdn: p.msisdn };
    });
    if (failed) await notify(failed.buyer, "Payment didn't go through", `${collectionFailureReason(status, message, failed.msisdn)} Nothing was charged. Open the order to try again.`, "AUTO_PAYMENT_FAILED", dl(id)).catch(() => undefined);
    return;
  }
  const out = await db.runTransaction(async (tx) => {
    const [os, ps] = await Promise.all([tx.get(A.order(id)), tx.get(A.payment(id, reference))]);
    const o = os.data(), p = ps.data();
    if (!o || !p) return { kind: "unknown" as const };
    if (["CONFIRMED", "REFUND_DUE", "REFUNDED"].includes(p.status)) return { kind: "duplicate" as const };
    const amount = Number(p.amountMinor);
    writeLedger(tx, { kind: "vehicle", orderId: id, type: "HELD", leg: "vehicle_payment", party: "escrow", amountNgwee: amount, ref: reference, partyUid: o.buyerUid });
    const open = PAYABLE.includes(o.status) && !o.hold;
    const applied = open ? Math.min(amount, Math.max(0, o.totalMinor - o.receivedMinor)) : 0;
    const excess = amount - applied;
    const received = o.receivedMinor + applied;
    const funded = received >= o.totalMinor;
    tx.update(ps.ref, { status: excess > 0 && applied === 0 ? "REFUND_DUE" : "CONFIRMED", appliedMinor: applied, excessMinor: excess, confirmedAtMs: now(), providerStatus: String(status).slice(0, 40) });
    const upd: Record<string, unknown> = { receivedMinor: received, paymentsConfirmed: FieldValue.increment(applied > 0 ? 1 : 0), lastPaymentAtMs: now(),
      ...(o.pendingRef === reference ? { pendingRef: null } : {}) };
    if (excess > 0) {
      writeLedger(tx, { kind: "vehicle", orderId: id, type: "REFUNDED", leg: "excess_refund", party: "payer", partyUid: o.buyerUid, amountNgwee: excess, ref: reference,
        note: open ? "Paid more than the balance" : `Payment arrived after the order was ${String(o.status).toLowerCase()}` });
      upd.refundedMinor = FieldValue.increment(excess);
    }
    if (applied > 0) {
      const to: OrderStatus = funded ? "FUNDED" : "PART_PAID";
      moveOrder(tx, id, o.status, to, { ...upd, escrowStatus: funded ? "LOCKED" : "HOLDING", ...(funded ? { fundedAtMs: now(), reservationUntilMs: null } : {}) }, "provider",
        funded ? "FULLY_PAID_ESCROW_LOCKED" : "PAYMENT_CONFIRMED");
      if (o.status !== to) setVehicle(tx, o.vehicleId, to, id);
    } else tx.update(os.ref, upd);
    timeline(tx, id, excess > 0 ? "EXCESS_REFUND_DUE" : "PAYMENT_RECEIVED", "provider", { ref: reference, appliedMinor: applied, excessMinor: excess });
    return { kind: "ok" as const, o, p, applied, excess, funded, received };
  });
  if (out.kind !== "ok") { if (out.kind === "unknown") logger.warn("vehicle payment: no such payment", { reference }); return; }
  const { o, p, applied, excess, funded, received } = out;
  if (excess > 0) await refundTo(id, `SELO-REF-${reference}`, o.buyerUid, excess, p.msisdn, o.currency, "vehicle_excess_refund");
  if (applied > 0) {
    await (await import("../payments/receipts")).issueReceipt({ reference, kind: "vehicle", refId: id, payerUid: o.buyerUid, payerName: o.buyerName ?? "", payerMsisdn: o.buyerMsisdn ?? "",
      onBehalfOf: { type: "dealer", name: o.dealerName, uid: o.dealerUid, via: "Selo Escrow" },
      lines: [{ label: `${o.number} · payment ${p.seq} · ${o.vehicleTitle} (held in Selo Escrow)`, amountNgwee: applied, onBehalfOf: o.dealerName }],
      totalNgwee: applied, walletMsisdn: p.msisdn, currency: o.currency }).then((rid) => A.payment(id, reference).update({ receiptId: rid })).catch((e) => logger.warn("vehicle receipt", String(e)));
    await notify(o.buyerUid, funded ? "Fully paid — money locked in escrow" : "Payment received", funded ? `${money(o.totalMinor, o.currency)} is locked in Selo Escrow. The dealer will arrange the handover.`
      : `${money(applied, o.currency)} received. ${money(received, o.currency)} of ${money(o.totalMinor, o.currency)} paid.`, "AUTO_PAYMENT", dl(id)).catch(() => undefined);
    if (funded) await notify(o.dealerUid, "Fully paid", `${o.vehicleTitle} is fully paid and the money is locked in escrow. Start the handover when the buyer is with you.`, "AUTO_FUNDED", dl(id)).catch(() => undefined);
  }
}

/** Pays money back to a wallet in pieces no bigger than the per-transaction limit (each its own payout, retried if it fails). */
async function refundTo(orderId: string, baseRef: string, uid: string, amountMinor: number, msisdn: string, currency: string, leg: string) {
  const o = (await A.order(orderId).get()).data();
  const c = await cfgFor(o?.countryCode ?? "ZM");
  const parts = splitInstallments(amountMinor, txnLimit(c, network(msisdn)));
  for (let i = 0; i < parts.length; i++) {
    const ref = parts.length === 1 ? baseRef : `${baseRef}-P${i + 1}`;
    if ((await db.doc(`payouts/${ref}`).get()).exists) continue; // already sent (idempotent)
    await disburse(ref, leg, uid, parts[i], msisdn, undefined, { currency, vehicleOrderId: orderId });
  }
}

/** Refund everything received on an order (cancellation, expiry, dealer release, admin decision). Runs once. */
export async function refundOrder(id: string, reason: string, by: string, to: OrderStatus = "REFUNDED", allowFrom: OrderStatus[] = [...PAYABLE, "FUNDED", "DISPUTED"], force = false) {
  const out = await db.runTransaction(async (tx) => {
    const o = (await tx.get(A.order(id))).data();
    if (!o || !allowFrom.includes(o.status)) return null;
    const pays = await tx.get(A.payments(id).where("status", "==", "CONFIRMED"));
    const amount = o.receivedMinor;
    const final: OrderStatus = amount > 0 ? to : to === "REFUNDED" ? "CANCELLED" : to;
    moveOrder(tx, id, o.status, final, { escrowStatus: amount > 0 ? "REFUNDED" : "NONE", refundReason: reason, refundedMinor: FieldValue.increment(amount), receivedMinor: 0,
      pendingRef: null, disputeOpen: false, hold: null, closedAtMs: now() }, by, amount > 0 ? "REFUNDED" : "CANCELLED", force);
    setVehicle(tx, o.vehicleId, final, id);
    if (amount > 0) writeLedger(tx, { kind: "vehicle", orderId: id, type: "REFUNDED", leg: "refund", party: "payer", partyUid: o.buyerUid, amountNgwee: amount, by, note: reason });
    // Repay each wallet what came from it (most recent first) so money goes back where it came from.
    const byWallet = new Map<string, number>();
    let left = amount;
    for (const p of pays.docs.sort((a, b) => b.get("seq") - a.get("seq"))) {
      if (left <= 0) break;
      const a = Math.min(left, Number(p.get("appliedMinor") ?? p.get("amountMinor")));
      byWallet.set(p.get("msisdn"), (byWallet.get(p.get("msisdn")) ?? 0) + a); left -= a;
    }
    if (left > 0 && o.walletMsisdn) byWallet.set(o.walletMsisdn, (byWallet.get(o.walletMsisdn) ?? 0) + left);
    return { o, amount, byWallet: [...byWallet.entries()], final };
  });
  if (!out) return false;
  let n = 0;
  for (const [msisdn, a] of out.byWallet) await refundTo(id, `SELO-REF-VEH-${id}-${++n}`, out.o.buyerUid, a, msisdn, out.o.currency, "vehicle_refund");
  const msg = out.amount > 0 ? `${reason} ${money(out.amount, out.o.currency)} is on its way back to your mobile money.` : reason;
  await notify(out.o.buyerUid, out.amount > 0 ? "Car purchase refunded" : "Car reservation ended", msg, "AUTO_REFUND", dl(id)).catch(() => undefined);
  await notify(out.o.dealerUid, out.amount > 0 ? "Order refunded" : "Reservation ended", `${out.o.number}: ${reason} ${out.o.vehicleTitle} is available again.`, "AUTO_REFUND", dl(id)).catch(() => undefined);
  await availableAgainAlert(out.o.vehicleId).catch(() => undefined);
  return true;
}

/* ================================================================== handover and release */

async function issueCode(id: string, o: any, c: CountryAuto, by: string, reuse: boolean) {
  const res = await db.runTransaction(async (tx) => {
    const cs = await tx.get(A.code(id));
    const cur = cs.data();
    if (cur?.locked) throw new HttpsError("failed-precondition", "The code is locked after too many wrong tries. SeloNaChipa support will review it.");
    if (cur && (cur.issues ?? 0) >= c.codeMaxIssues) throw new HttpsError("resource-exhausted", "No more codes can be sent for this order. Contact support.");
    if (reuse && cur && !cur.used && cur.expiresAtMs > now()) { const code = unseal(cur as { enc: string; iv: string; tag: string }); if (code) { tx.update(cs.ref, { issues: FieldValue.increment(1) }); return { code, expiresAtMs: cur.expiresAtMs }; } }
    const code = newCode6();
    const expiresAtMs = now() + c.codeExpiryHours * 3_600_000;
    tx.set(cs.ref, { hash: codeHash(id, code), ...seal(code), expiresAtMs, attempts: 0, locked: false, used: false, issues: (cur?.issues ?? 0) + 1, issuedAtMs: now(), buyerUid: o.buyerUid });
    expireCopy(tx, cs.ref, expiresAtMs, ["enc", "iv", "tag"]);
    timeline(tx, id, "CODE_ISSUED", by);
    return { code, expiresAtMs };
  });
  if (o.buyerMsisdn) {
    const { sendSms } = await import("../sms");
    await sendSms(o.buyerMsisdn, `SeloNaChipa: your car handover code for ${o.number} is ${res.code}. Give it to the dealer ONLY after you have inspected and accepted the car in the app.`,
      { eventType: "auto_handover_code", referenceId: id, sensitive: true }).catch(() => undefined);
  }
  await notify(o.buyerUid, "Your handover code", "Open the order to see your code. Give it to the dealer only after you accept the car.", "AUTO_CODE", dl(id)).catch(() => undefined);
  return res.expiresAtMs;
}

/** After operations reviewed a locked code: a fresh code to the buyer (operations never see it). */
export const issueCodeForAdmin = (id: string, o: any, c: CountryAuto, by: string) => issueCode(id, o, c, by, false);

/** Dealer: the buyer is with the car — start the handover. The buyer gets the code; the dealer never sees it. */
export const auto_startHandover = onCall(PAY, async (req) => {
  const { uid } = requireUser(req, "SELLER");
  const id = idOf(req.data?.orderId, "order");
  const o = await loadOrder(id);
  if (!isDealer(o, uid)) throw new HttpsError("not-found", "Order not found.");
  const c = await cfgFor(o.countryCode);
  await db.runTransaction(async (tx) => {
    const cur = (await tx.get(A.order(id))).data()!;
    if (cur.status !== "FUNDED" || cur.escrowStatus !== "LOCKED") throw new HttpsError("failed-precondition", cur.status === "HANDOVER_STARTED" ? "The handover has already started." : "The car must be fully paid before the handover.");
    if (cur.hold) throw new HttpsError("failed-precondition", "This order is on hold by SeloNaChipa.");
    moveOrder(tx, id, "FUNDED", "HANDOVER_STARTED", { handoverStartedAtMs: now(), handoverNote: text(req.data?.note, 200) }, uid, "HANDOVER_STARTED");
    setVehicle(tx, cur.vehicleId, "HANDOVER_STARTED", id);
  });
  const expiresAtMs = await issueCode(id, o, c, uid, false);
  return { ok: true, codeExpiresAtMs: expiresAtMs, message: "The buyer has the code. They'll give it to you after they inspect and accept the car." };
});

/** Buyer: send my code again (same code while it's valid; a new one once expired). */
export const auto_resendCode = onCall(PAY, async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.orderId, "order");
  const o = await loadOrder(id);
  if (!isBuyer(o, uid)) throw new HttpsError("not-found", "Order not found.");
  if (!["HANDOVER_STARTED", "ACCEPTED"].includes(o.status)) throw new HttpsError("failed-precondition", "There's no handover in progress.");
  const expiresAtMs = await issueCode(id, o, await cfgFor(o.countryCode), uid, true);
  return { ok: true, codeExpiresAtMs: expiresAtMs };
});

/**
 * Buyer: I have inspected the car and accept it. Requires the explicit acknowledgement (never preselected) and records
 * the checklist, time and device. After this, the code can release the money.
 */
export const auto_accept = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.orderId, "order");
  if (req.data?.acknowledge !== true) throw new HttpsError("invalid-argument", "Tick the acknowledgement to accept the car.");
  const checklist = (req.data?.checklist ?? {}) as Record<string, unknown>;
  const items = HANDOVER_CHECKLIST.map((i) => ({ key: i.key, label: i.label, checked: checklist[i.key] === true }));
  await db.runTransaction(async (tx) => {
    const o = (await tx.get(A.order(id))).data();
    if (!o || !isBuyer(o, uid)) throw new HttpsError("not-found", "Order not found.");
    if (o.status !== "HANDOVER_STARTED") throw new HttpsError("failed-precondition", o.status === "ACCEPTED" ? "You've already accepted this car." : "The dealer hasn't started the handover yet.");
    tx.create(A.acceptance(id), { buyerUid: uid, items, unchecked: items.filter((i) => !i.checked).map((i) => i.key), acknowledgement:
      "I have inspected the vehicle and its documents in person, I accept it in its current condition, and I understand that giving my handover code to the dealer releases the money from escrow.",
      note: text(req.data?.note, 500), atMs: now(), device: text(req.data?.device, 80) || null, appVersion: text(req.data?.appVersion, 20) || null, ip: req.rawRequest?.ip ?? null });
    moveOrder(tx, id, "HANDOVER_STARTED", "ACCEPTED", { acceptedAtMs: now() }, uid, "BUYER_ACCEPTED");
  });
  const o = await loadOrder(id);
  await notify(o.dealerUid, "The buyer accepted the car", `Ask ${o.buyerName} for the handover code and enter it to complete the sale.`, "AUTO_ACCEPTED", dl(id)).catch(() => undefined);
  return { ok: true, message: "Accepted. Now give your code to the dealer." };
});

/**
 * The release itself, in the caller's transaction: escrow → dealer's Selo Ledger (net), commission and fee → platform,
 * third-party services → owed to each provider. Guarded so it can happen only once.
 */
function settleInTx(tx: Transaction, id: string, o: any, by: string, lines: QuoteLine[], extra: Record<string, unknown>, to: OrderStatus, guardExists: boolean, force = false, feeMode: FeeMode = "SALE") {
  if (guardExists) throw new HttpsError("already-exists", "This order was already settled.");
  const s = settlement(lines, o.feeSnapshot);
  const L = (leg: any, party: any, amount: number, x: Record<string, unknown> = {}) => amount > 0 &&
    writeLedger(tx, { kind: "vehicle", orderId: id, type: "RELEASED", leg, party, amountNgwee: amount, by, ...x });
  // Withdrawal mode: the dealer is credited the full eligible amount; commission + platform fee accrue and are collected on withdrawal.
  const deferred = feeMode === "WITHDRAWAL";
  const credited = s.netMinor + (deferred ? s.platformMinor : 0);
  // What the dealer actually received into the Selo Ledger now (stored on the order and shown in notifications).
  const out = deferred ? { ...s, netMinor: credited, commissionDeferredMinor: s.platformMinor } : s;
  L("seller_proceeds", "seller", credited, { partyUid: o.dealerUid, note: `${o.number} · to Selo Ledger` });
  if (!deferred) { L("commission", "platform", s.commissionMinor + s.serviceCommissionMinor); L("platform_fee", "platform", s.platformFeeMinor); }
  for (const t of s.thirdParty) {
    L("third_party_service", "provider", t.amountMinor, { note: `${t.label} · ${t.provider}` });
    tx.set(A.payable(id, t.serviceId ?? t.label.replace(/\W+/g, "_").slice(0, 30)), { orderId: id, number: o.number, label: t.label, provider: t.provider, amountMinor: t.amountMinor,
      currency: o.currency, countryCode: o.countryCode, status: "OWED", createdAtMs: now() });
  }
  const inc = FieldValue.increment(credited);
  tx.set(db.doc(`sellerStats/${o.dealerUid}`), { earningsNgwee: inc, todayNgwee: inc, monthNgwee: inc, monthOrders: FieldValue.increment(1), lastCreditAt: FieldValue.serverTimestamp() }, { merge: true });
  tx.set(db.doc(`ledgers/${o.dealerUid}/entries/vehicle_${id}`), { type: "sale_credit", kind: "vehicle", orderId: id, gross: s.vehicleMinor + s.dealerServicesMinor,
    platformFee: deferred ? 0 : s.platformMinor, commission: deferred ? 0 : s.commissionMinor + s.serviceCommissionMinor, net: credited, balanceDelta: credited,
    commissionDeferredMinor: deferred ? s.platformMinor : 0, item: o.vehicleTitle, currency: o.currency, note: `${o.number} · vehicle sale`, at: FieldValue.serverTimestamp() });
  sellerCutInTx(tx, feeMode, { sellerUid: o.dealerUid, kind: "vehicle", orderId: id, key: id, creditedMinor: s.netMinor, cutMinor: s.platformMinor, currency: o.currency, countryCode: o.countryCode,
    note: "vehicle commission + platform fee", revenues: [{ id: `rev_release_vehicle_${id}`, data: { source: "vehicle_sales", kind: "vehicle", orderId: id, countryCode: o.countryCode, currency: o.currency, providerUid: o.dealerUid, customerUid: o.buyerUid, grossNgwee: s.vehicleMinor,
      amountNgwee: s.platformMinor - s.serviceCommissionMinor, breakdown: { commission: s.commissionMinor, platform_fee: s.platformFeeMinor } } },
      // The dealer's services are car services: their own line, shared with the partner and referrer like any other service.
      { id: `rev_release_vehicle_svc_${id}`, data: { source: "service_commission", kind: "vehicle", orderId: id, countryCode: o.countryCode, currency: o.currency, providerUid: o.dealerUid, customerUid: o.buyerUid,
        amountNgwee: s.serviceCommissionMinor, grossNgwee: s.dealerServicesMinor, breakdown: { service_commission: s.serviceCommissionMinor } } }] });
  tx.create(db.doc(`escrow_releases/vehicle_${id}`), { kind: "vehicle", orderId: id, dealerUid: o.dealerUid, netMinor: credited, by, at: FieldValue.serverTimestamp() });
  moveOrder(tx, id, o.status, to, { escrowStatus: to === "PARTLY_REFUNDED" ? "PARTLY_REFUNDED" : "RELEASED", settlement: out, settledAtMs: now(), closedAtMs: now(), disputeOpen: false, ...extra }, by, force ? "ESCROW_RELEASED_BY_SELONACHIPA" : "ESCROW_RELEASED", force);
  setVehicle(tx, o.vehicleId, to, id);
  return out;
}

/**
 * Dealer enters the buyer's code. Releases only when: fully paid, handover started, buyer accepted, valid unexpired
 * unused code, no dispute, no hold. Wrong codes count; at the limit the code locks for review.
 */
export const auto_confirmDelivery = onCall(PAY, async (req) => {
  const { uid } = requireUser(req, "SELLER");
  const id = idOf(req.data?.orderId, "order");
  const code = String(req.data?.code ?? "").replace(/\D/g, "");
  if (code.length !== 6) throw new HttpsError("invalid-argument", "Enter the 6-digit code.");
  const o0 = await loadOrder(id);
  if (!isDealer(o0, uid)) throw new HttpsError("not-found", "Order not found.");
  const c = await cfgFor(o0.countryCode);
  const feeMode = await sellerFeeMode();
  const r = await db.runTransaction(async (tx) => {
    const [os, cs, g] = await Promise.all([tx.get(A.order(id)), tx.get(A.code(id)), tx.get(db.doc(`escrow_releases/vehicle_${id}`))]);
    const o = os.data()!, k = cs.data();
    const probs = releaseProblems({ status: o.status, receivedMinor: o.receivedMinor, totalMinor: o.totalMinor, handoverStartedAtMs: o.handoverStartedAtMs, acceptedAtMs: o.acceptedAtMs,
      disputeOpen: o.disputeOpen, hold: o.hold, escrowStatus: o.escrowStatus });
    if (probs.length) return { ok: false as const, error: probs.map((p) => RELEASE_HELP[p]).join(" ") };
    if (!k || k.used) return { ok: false as const, error: "There's no active code. Ask the buyer to resend it from the app." };
    if (k.locked) return { ok: false as const, error: "The code is locked after too many wrong tries. SeloNaChipa support will review it." };
    if (k.expiresAtMs < now()) return { ok: false as const, error: "The code has expired. Ask the buyer to tap 'Send code again'." };
    if (!sameHash(k.hash, codeHash(id, code))) {
      const attempts = (k.attempts ?? 0) + 1, locked = attempts >= c.codeMaxAttempts;
      tx.update(cs.ref, { attempts, locked, lastWrongAtMs: now(), ...(locked ? { enc: FieldValue.delete(), iv: FieldValue.delete(), tag: FieldValue.delete() } : {}) });
      timeline(tx, id, locked ? "CODE_LOCKED" : "CODE_WRONG", uid, { attempts });
      return { ok: false as const, error: locked ? "Wrong code. The code is now locked and SeloNaChipa will review this handover." : `Wrong code. ${c.codeMaxAttempts - attempts} ${c.codeMaxAttempts - attempts === 1 ? "try" : "tries"} left.`, locked };
    }
    tx.update(cs.ref, { used: true, usedAtMs: now(), enc: FieldValue.delete(), iv: FieldValue.delete(), tag: FieldValue.delete() });
    const s = settleInTx(tx, id, o, uid, o.lines, { completedAtMs: now() }, "COMPLETED", g.exists, false, feeMode);
    return { ok: true as const, s, o };
  });
  if (!r.ok) {
    if ((r as any).locked) { await audit({ uid: "system" }, "auto_code_locked", `vehicleOrders/${id}`, null, { dealerUid: uid }).catch(() => undefined);
      await notify(o0.buyerUid, "Handover code locked", "The dealer entered a wrong code too many times. Your money stays in escrow; SeloNaChipa will contact you.", "AUTO_CODE_LOCKED", dl(id)).catch(() => undefined); }
    throw new HttpsError("failed-precondition", r.error);
  }
  await notify(o0.buyerUid, "Congratulations on your car", `${o0.vehicleTitle} is yours. Please rate ${o0.dealerName}.`, "AUTO_COMPLETED", dl(id)).catch(() => undefined);
  await notify(o0.dealerUid, "Sale completed", `${money(r.s.netMinor, o0.currency)} added to your Selo Ledger.`, "AUTO_SETTLED", dl(id)).catch(() => undefined);
  return { ok: true, settlement: r.s, netText: money(r.s.netMinor, o0.currency) };
});

/** Admin release (dispute decided for the dealer, or a locked code reviewed) — same settlement, no code. */
export async function adminRelease(id: string, by: string, note: string) {
  const feeMode = await sellerFeeMode();
  const r = await db.runTransaction(async (tx) => {
    const [os, g] = await Promise.all([tx.get(A.order(id)), tx.get(db.doc(`escrow_releases/vehicle_${id}`))]);
    const o = os.data();
    if (!o) throw new HttpsError("not-found", "Order not found.");
    if (o.receivedMinor < o.totalMinor || !["LOCKED"].includes(o.escrowStatus)) throw new HttpsError("failed-precondition", "Only a fully paid order with money locked in escrow can be released.");
    if (!["FUNDED", "HANDOVER_STARTED", "ACCEPTED", "DISPUTED"].includes(o.status)) throw new HttpsError("failed-precondition", "This order can't be released now.");
    // A SeloNaChipa decision may complete the sale from any of these states (no code); the audit trail records who and why.
    const s = settleInTx(tx, id, o, by, o.lines, { completedAtMs: now(), releasedByAdmin: by, releaseNote: note, hold: null }, "COMPLETED", g.exists, true, feeMode);
    return { o, s };
  });
  await notify(r.o.dealerUid, "Sale completed", `${money(r.s.netMinor, r.o.currency)} added to your Selo Ledger (${note}).`, "AUTO_SETTLED", dl(id)).catch(() => undefined);
  await notify(r.o.buyerUid, "Order completed", `SeloNaChipa released the payment for ${r.o.vehicleTitle} to the dealer: ${note}.`, "AUTO_COMPLETED", dl(id)).catch(() => undefined);
  return r.s;
}

/** Partial outcome: the buyer gets `refundMinor` back (from the car price first), the rest settles to the dealer. */
export async function adminPartial(id: string, refundMinor: number, by: string, note: string) {
  const feeMode = await sellerFeeMode();
  const r = await db.runTransaction(async (tx) => {
    const [os, g, pays] = await Promise.all([tx.get(A.order(id)), tx.get(db.doc(`escrow_releases/vehicle_${id}`)), tx.get(A.payments(id).where("status", "==", "CONFIRMED"))]);
    const o = os.data();
    if (!o) throw new HttpsError("not-found", "Order not found.");
    if (o.escrowStatus !== "LOCKED" || o.receivedMinor < o.totalMinor) throw new HttpsError("failed-precondition", "Only a fully paid order with money locked in escrow can be split.");
    if (!(refundMinor > 0 && refundMinor < o.totalMinor)) throw new HttpsError("invalid-argument", "The refund must be more than zero and less than the total.");
    let left = refundMinor;
    const lines: QuoteLine[] = (o.lines as QuoteLine[]).map((l) => ({ ...l }));
    for (const pass of ["vehicle", "DEALER", "THIRD_PARTY"]) for (const l of lines) {
      if (left <= 0) break;
      const hit = pass === "vehicle" ? l.kind === "vehicle" : l.kind !== "vehicle" && l.payee === pass;
      if (!hit) continue;
      const cut = Math.min(left, l.amountMinor); l.amountMinor -= cut; left -= cut;
    }
    writeLedger(tx, { kind: "vehicle", orderId: id, type: "REFUNDED", leg: "refund", party: "payer", partyUid: o.buyerUid, amountNgwee: refundMinor, by, note });
    if (!["FUNDED", "HANDOVER_STARTED", "ACCEPTED", "DISPUTED"].includes(o.status)) throw new HttpsError("failed-precondition", "This order can't be split now.");
    const s = settleInTx(tx, id, o, by, lines.filter((l) => l.amountMinor > 0),
      { refundedMinor: FieldValue.increment(refundMinor), partialRefundMinor: refundMinor, releaseNote: note, hold: null }, "PARTLY_REFUNDED", g.exists, true, feeMode);
    const wallet = pays.docs.sort((a, b) => b.get("seq") - a.get("seq"))[0]?.get("msisdn") ?? o.walletMsisdn;
    return { o, s, wallet };
  });
  await refundTo(id, `SELO-REF-VEH-${id}-PART`, r.o.buyerUid, refundMinor, r.wallet, r.o.currency, "vehicle_partial_refund");
  await notify(r.o.buyerUid, "Dispute decided", `${money(refundMinor, r.o.currency)} is being refunded to you. ${note}`, "AUTO_DISPUTE", dl(id)).catch(() => undefined);
  await notify(r.o.dealerUid, "Dispute decided", `${money(r.s.netMinor, r.o.currency)} added to your Selo Ledger after a partial refund to the buyer. ${note}`, "AUTO_DISPUTE", dl(id)).catch(() => undefined);
  return r.s;
}

/* ================================================================== disputes */

/** Report a problem. The money stays in escrow while SeloNaChipa reviews it; nothing releases on a timer. */
export const auto_dispute = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.orderId, "order");
  const reason = String(req.data?.reason ?? "");
  if (!(DISPUTE_REASONS as readonly string[]).includes(reason)) throw new HttpsError("invalid-argument", "Choose what went wrong.");
  const description = text(req.data?.description, 2000);
  if (description.length < 10) throw new HttpsError("invalid-argument", "Describe the problem in a sentence or two.");
  const evidence = (Array.isArray(req.data?.evidence) ? req.data.evidence : []).slice(0, 10).map(String);
  if (evidence.some((p: string) => !p.replace(/^\//, "").startsWith(`incidents/${uid}/`))) throw new HttpsError("invalid-argument", "Evidence must be uploaded from your own account.");
  const disputeId = `VD_${id}_${Date.now().toString(36)}`;
  const o = await db.runTransaction(async (tx) => {
    const o = (await tx.get(A.order(id))).data();
    if (!o || (!isBuyer(o, uid) && !isDealer(o, uid))) throw new HttpsError("not-found", "Order not found.");
    if (o.disputeOpen) throw new HttpsError("already-exists", "There's already an open problem report on this order.");
    if (!["FUNDED", "HANDOVER_STARTED", "ACCEPTED", "PART_PAID", "PAYMENT_OVERDUE"].includes(o.status)) throw new HttpsError("failed-precondition", "Problems can be reported while the money is in escrow.");
    const by = isBuyer(o, uid) ? "BUYER" : "DEALER";
    tx.create(A.dispute(disputeId), { orderId: id, number: o.number, vehicleId: o.vehicleId, vehicleTitle: o.vehicleTitle, buyerUid: o.buyerUid, dealerUid: o.dealerUid, openedBy: by, openedByUid: uid,
      reason, reasonLabel: DISPUTE_LABEL[reason as keyof typeof DISPUTE_LABEL], description, evidence: evidence.map((p: string) => p.replace(/^\//, "")), status: "OPEN", prevStatus: o.status,
      amountHeldMinor: o.receivedMinor, currency: o.currency, countryCode: o.countryCode, messages: [], createdAtMs: now() });
    if (["FUNDED", "HANDOVER_STARTED", "ACCEPTED"].includes(o.status)) moveOrder(tx, id, o.status, "DISPUTED", { disputeOpen: true, disputeId, prevStatus: o.status }, uid, "DISPUTE_OPENED");
    else { tx.update(A.order(id), { disputeOpen: true, disputeId, hold: "dispute", updatedAtMs: now() }); timeline(tx, id, "DISPUTE_OPENED", uid); }
    return o;
  });
  await notify(isBuyer(o, uid) ? o.dealerUid : o.buyerUid, "A problem was reported", `${o.number}: ${DISPUTE_LABEL[reason as keyof typeof DISPUTE_LABEL]}. The money stays in escrow while SeloNaChipa reviews it.`, "AUTO_DISPUTE", dl(id)).catch(() => undefined);
  await audit({ uid }, "auto_dispute_opened", `vehicleDisputes/${disputeId}`, null, { reason }).catch(() => undefined);
  return { disputeId, message: "Reported. Your money stays locked in escrow. SeloNaChipa will review the evidence from both sides and contact you." };
});

/** Add a reply or evidence to an open dispute (buyer or dealer). */
export const auto_disputeRespond = onCall(async (req) => {
  const { uid } = requireUser(req);
  const ref = A.dispute(String(req.data?.disputeId ?? "").slice(0, 80));
  const msg = text(req.data?.text, 1500);
  const evidence = (Array.isArray(req.data?.evidence) ? req.data.evidence : []).slice(0, 10).map(String);
  if (evidence.some((p: string) => !p.replace(/^\//, "").startsWith(`incidents/${uid}/`))) throw new HttpsError("invalid-argument", "Evidence must be uploaded from your own account.");
  await db.runTransaction(async (tx) => {
    const d = (await tx.get(ref)).data();
    if (!d || (d.buyerUid !== uid && d.dealerUid !== uid)) throw new HttpsError("not-found", "Report not found.");
    if (d.status !== "OPEN") throw new HttpsError("failed-precondition", "This report is closed.");
    tx.update(ref, { messages: FieldValue.arrayUnion({ by: d.buyerUid === uid ? "BUYER" : "DEALER", text: msg, evidence: evidence.map((p: string) => p.replace(/^\//, "")), atMs: now() }), updatedAtMs: now() });
  });
  return { ok: true };
});

/* ================================================================== reservations and cancellation */

/** Buyer cancels before the car is fully paid: anything paid is refunded in full. */
export const auto_cancel = onCall(PAY, async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.orderId, "order");
  const o = await loadOrder(id);
  if (!isBuyer(o, uid)) throw new HttpsError("not-found", "Order not found.");
  if (!PAYABLE.includes(o.status)) throw new HttpsError("failed-precondition", ["FUNDED", "HANDOVER_STARTED", "ACCEPTED"].includes(o.status) ? "The car is fully paid. Use 'Report a problem' if something is wrong." : "This order can't be cancelled.");
  if (o.pendingRef) { const p = (await A.payment(id, o.pendingRef).get()).data(); if (p?.status === "PENDING") throw new HttpsError("failed-precondition", "A payment is still awaiting approval. Try again in a few minutes."); }
  await refundOrder(id, "You cancelled the purchase.", uid, "REFUNDED", PAYABLE);
  return { ok: true };
});

/** Dealer gives an overdue buyer more time. */
export const auto_extendReservation = onCall(async (req) => {
  const { uid } = requireUser(req, "SELLER");
  const id = idOf(req.data?.orderId, "order");
  const hours = Math.round(Number(req.data?.hours ?? 24));
  if (!(hours >= 1 && hours <= 168)) throw new HttpsError("invalid-argument", "Extend by 1–168 hours.");
  const o = await db.runTransaction(async (tx) => {
    const o = (await tx.get(A.order(id))).data();
    if (!o || !isDealer(o, uid)) throw new HttpsError("not-found", "Order not found.");
    if (!PAYABLE.includes(o.status)) throw new HttpsError("failed-precondition", "Only unpaid reservations can be extended.");
    const until = Math.max(now(), Number(o.reservationUntilMs ?? 0)) + hours * 3_600_000;
    const to: OrderStatus = o.status === "PAYMENT_OVERDUE" ? "PART_PAID" : o.status;
    tx.update(A.order(id), { status: to, reservationUntilMs: until, updatedAtMs: now(), extensions: FieldValue.increment(1) });
    timeline(tx, id, "RESERVATION_EXTENDED", uid, { hours });
    return { buyerUid: o.buyerUid as string, dealerName: o.dealerName as string, vehicleTitle: o.vehicleTitle as string, until };
  });
  await notify(o.buyerUid, "More time to pay", `${o.dealerName} extended your reservation of ${o.vehicleTitle} by ${hours} hours.`, "AUTO_EXTENDED", dl(id)).catch(() => undefined);
  return { ok: true, reservationUntilMs: o.until };
});

/** Dealer releases an overdue reservation: the buyer is refunded in full and the car is listed again. */
export const auto_releaseReservation = onCall(PAY, async (req) => {
  const { uid } = requireUser(req, "SELLER");
  const id = idOf(req.data?.orderId, "order");
  const o = await loadOrder(id);
  if (!isDealer(o, uid)) throw new HttpsError("not-found", "Order not found.");
  if (o.status !== "PAYMENT_OVERDUE" && !(o.status === "RESERVED" && (o.reservationUntilMs ?? 0) < now())) throw new HttpsError("failed-precondition", "You can release a reservation once its payment time has run out.");
  await refundOrder(id, "The reservation ran out before the car was fully paid.", uid, "REFUNDED", ["PAYMENT_OVERDUE", "RESERVED"]);
  return { ok: true };
});

/* ================================================================== views */

function buyerProtection(o: any) {
  const s = o.status as OrderStatus;
  return { status: s, help: statusHelp[s], escrow: o.escrowStatus, steps: [
    { key: "paid", label: "Pay in full into Selo Escrow", done: o.receivedMinor >= o.totalMinor },
    { key: "handover", label: "Dealer starts the handover", done: !!o.handoverStartedAtMs },
    { key: "inspect", label: "Inspect the car with the checklist", done: !!o.acceptedAtMs },
    { key: "accept", label: "Accept the car in the app", done: !!o.acceptedAtMs },
    { key: "code", label: "Give your code to the dealer", done: s === "COMPLETED" },
  ] };
}

/** Order detail for the buyer or the dealer (each sees only their side). The code only for the buyer during the handover. */
export const auto_order = onCall(PAY, async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.orderId, "order");
  const o = await loadOrder(id);
  const buyer = isBuyer(o, uid), dealer = isDealer(o, uid);
  if (!buyer && !dealer) throw new HttpsError("not-found", "Order not found.");
  const [pays, tl, acc, k, disp, rev] = await Promise.all([A.payments(id).orderBy("seq", "asc").get(), db.collection(`vehicleOrders/${id}/timeline`).orderBy("atMs", "asc").limit(200).get(),
    A.acceptance(id).get(), A.code(id).get(), o.disputeId ? A.dispute(o.disputeId).get() : null, A.review(id).get()]);
  const c = await cfgFor(o.countryCode);
  let code: string | null = null, codeExpiresAtMs: number | null = null, codeLocked = false;
  if (k.exists) {
    codeLocked = k.get("locked") === true; codeExpiresAtMs = k.get("expiresAtMs") ?? null;
    if (buyer && ["HANDOVER_STARTED", "ACCEPTED"].includes(o.status) && !k.get("used") && !codeLocked && (codeExpiresAtMs ?? 0) > now()) code = unseal(k.data() as { enc: string; iv: string; tag: string });
  }
  const limit = txnLimit(c, o.walletMsisdn ? network(o.walletMsisdn) : null);
  const next = PAYABLE.includes(o.status) ? nextInstallment(o.totalMinor, o.receivedMinor, limit) : 0;
  const s = settlement(o.lines, o.feeSnapshot);
  return {
    ...orderSummary(id, o), as: buyer ? "BUYER" : "DEALER", lines: (o.lines as QuoteLine[]).map((l) => ({ ...l, amountText: money(l.amountMinor, o.currency) })),
    balanceMinor: Math.max(0, o.totalMinor - o.receivedMinor), balanceText: money(Math.max(0, o.totalMinor - o.receivedMinor), o.currency),
    nextPaymentMinor: next, nextPaymentText: next ? money(next, o.currency) : null, perPaymentMaxMinor: limit, pendingRef: o.pendingRef ?? null,
    payments: pays.docs.map((p) => ({ ref: p.id, seq: p.get("seq"), amountMinor: p.get("amountMinor"), amountText: money(p.get("amountMinor"), o.currency), status: p.get("status"),
      network: p.get("network"), wallet: buyer ? p.get("msisdn") : undefined, createdAtMs: p.get("createdAtMs"), confirmedAtMs: p.get("confirmedAtMs") ?? null, receiptId: buyer ? p.get("receiptId") ?? null : undefined,
      excessMinor: p.get("excessMinor") ?? 0 })),
    timeline: tl.docs.map((t) => ({ event: t.get("event"), atMs: t.get("atMs"), by: t.get("by") === o.buyerUid ? "BUYER" : t.get("by") === o.dealerUid ? "DEALER" : t.get("by") === "provider" ? "PAYMENT" : "SELONACHIPA" })),
    escrowStatus: o.escrowStatus, handoverStartedAtMs: o.handoverStartedAtMs ?? null, acceptedAtMs: o.acceptedAtMs ?? null,
    acceptance: acc.exists ? { atMs: acc.get("atMs"), items: acc.get("items"), unchecked: acc.get("unchecked") } : null,
    checklist: HANDOVER_CHECKLIST, code, codeExpiresAtMs, codeLocked, codeAttemptsLeft: k.exists ? Math.max(0, c.codeMaxAttempts - (k.get("attempts") ?? 0)) : c.codeMaxAttempts,
    releaseChecks: dealer ? releaseProblems({ status: o.status, receivedMinor: o.receivedMinor, totalMinor: o.totalMinor, handoverStartedAtMs: o.handoverStartedAtMs, acceptedAtMs: o.acceptedAtMs,
      disputeOpen: o.disputeOpen, hold: o.hold, escrowStatus: o.escrowStatus }).map((p) => ({ key: p, text: RELEASE_HELP[p] })) : undefined,
    settlement: dealer ? { ...(o.settlement ?? s), preview: !o.settlement, thirdParty: (o.settlement ?? s).thirdParty } : undefined,
    dispute: disp?.exists ? { id: disp.id, ...disp.data(), buyerUid: undefined, dealerUid: undefined } : null,
    review: rev.exists ? rev.data() : null, protection: buyer ? buyerProtection(o) : undefined,
    vehicle: { id: o.vehicleId, title: o.vehicleTitle },
  };
});

/** My car orders (as buyer, or as dealer). */
export const auto_orders = onCall(async (req) => {
  const { uid } = requireUser(req);
  const as = req.data?.as === "DEALER" ? "dealerUid" : "buyerUid";
  const q = await A.orders().where(as, "==", uid).orderBy("createdAtMs", "desc").limit(100).get();
  return { orders: q.docs.map((d) => orderSummary(d.id, d.data())) };
});

/** Verified review after a completed purchase: five aspects, 1–5 each. One per order. */
export const auto_review = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = idOf(req.data?.orderId, "order");
  const aspects = ["accuracy", "communication", "documents", "handover", "value"] as const;
  const scores: Record<string, number> = {};
  for (const a of aspects) { const n = Math.round(Number(req.data?.scores?.[a])); if (!(n >= 1 && n <= 5)) throw new HttpsError("invalid-argument", "Rate each part from 1 to 5."); scores[a] = n; }
  const overall = Math.round((aspects.reduce((s, a) => s + scores[a], 0) / aspects.length) * 10) / 10;
  await db.runTransaction(async (tx) => {
    const [os, rs] = await Promise.all([tx.get(A.order(id)), tx.get(A.review(id))]);
    const o = os.data();
    if (!o || !isBuyer(o, uid)) throw new HttpsError("not-found", "Order not found.");
    if (!["COMPLETED", "PARTLY_REFUNDED"].includes(o.status)) throw new HttpsError("failed-precondition", "You can review after the purchase is completed.");
    if (rs.exists) throw new HttpsError("already-exists", "You've already reviewed this purchase.");
    tx.create(rs.ref, { orderId: id, vehicleId: o.vehicleId, vehicleTitle: o.vehicleTitle, dealerUid: o.dealerUid, buyerUid: uid, buyerName: o.buyerName, scores, overall,
      text: text(req.data?.text, 800), verifiedPurchase: true, atMs: now() });
    tx.set(A.dealer(o.dealerUid), { rating: { sum: FieldValue.increment(overall), count: FieldValue.increment(1) } }, { merge: true });
  });
  return { ok: true, overall };
});

/** Dealer dashboard: every figure from real records. */
export const auto_dealerDashboard = onCall(async (req) => {
  const { uid } = requireUser(req, "SELLER");
  const monthStart = new Date(); monthStart.setUTCDate(1); monthStart.setUTCHours(0, 0, 0, 0);
  const [d, stats, vs, os, th, reqs] = await Promise.all([A.dealer(uid).get(), db.doc(`sellerStats/${uid}`).get(), A.vehicles().where("dealerUid", "==", uid).limit(500).get(),
    A.orders().where("dealerUid", "==", uid).orderBy("createdAtMs", "desc").limit(300).get(), A.threads().where("dealerUid", "==", uid).orderBy("updatedAtMs", "desc").limit(200).get(),
    A.inspections().where("dealerUid", "==", uid).where("status", "in", ["REQUESTED", "SCHEDULED"]).limit(50).get()]);
  if (!d.exists) return { dealer: null };
  const currency = d.get("countryCode") ? await currencyFor(d.get("countryCode")) : "ZMW";
  const count = (s: string) => vs.docs.filter((v) => v.get("status") === s).length;
  const orders = os.docs.map((o) => ({ id: o.id, ...o.data() })) as any[];
  const inEscrow = orders.filter((o) => ["PART_PAID", "PAYMENT_OVERDUE", "FUNDED", "HANDOVER_STARTED", "ACCEPTED", "DISPUTED", "RESERVED"].includes(o.status)).reduce((s, o) => s + (o.receivedMinor ?? 0), 0);
  const soldMonth = orders.filter((o) => ["COMPLETED", "PARTLY_REFUNDED"].includes(o.status) && (o.settledAtMs ?? 0) >= monthStart.getTime());
  const attention = [
    ...orders.filter((o) => o.status === "FUNDED").map((o) => ({ kind: "handover", orderId: o.id, text: `${o.vehicleTitle}: fully paid — start the handover` })),
    ...orders.filter((o) => o.status === "ACCEPTED").map((o) => ({ kind: "code", orderId: o.id, text: `${o.vehicleTitle}: buyer accepted — enter their code` })),
    ...orders.filter((o) => o.status === "PAYMENT_OVERDUE").map((o) => ({ kind: "overdue", orderId: o.id, text: `${o.vehicleTitle}: payment overdue — extend or release` })),
    ...orders.filter((o) => o.status === "DISPUTED").map((o) => ({ kind: "dispute", orderId: o.id, text: `${o.vehicleTitle}: problem reported — respond with evidence` })),
    ...th.docs.filter((t) => t.get("offer.status") === "OPEN" && t.get("offer.by") === "BUYER" && t.get("offer.expiresAtMs") > now()).map((t) => ({ kind: "offer", threadId: t.id, text: `${t.get("vehicleTitle")}: offer ${money(t.get("offer.amountMinor"), t.get("currency"))} waiting` })),
    ...vs.docs.filter((v) => v.get("publishRequested") === true && v.get("status") === "DRAFT").map((v) => ({ kind: "verification", vehicleId: v.id, text: `${v.get("title")}: waiting for your verification` })),
    ...reqs.docs.map((r) => ({ kind: "inspection", vehicleId: r.get("vehicleId"), text: `${r.get("vehicleTitle")}: independent inspection requested` })),
  ];
  return {
    dealer: { status: d.get("status"), kind: d.get("kind"), name: d.get("businessName") ?? d.get("contactName") ?? "", rating: d.get("rating") ?? { sum: 0, count: 0 } }, currency,
    ledgerBalanceMinor: Number(stats.get("earningsNgwee") ?? 0), inEscrowMinor: inEscrow,
    counts: { active: count("AVAILABLE"), reserved: count("RESERVED"), awaitingDelivery: count("PAID") + count("AWAITING_DELIVERY"), drafts: count("DRAFT"), paused: count("PAUSED"),
      soldThisMonth: soldMonth.length, enquiries: th.docs.filter((t) => (t.get("unreadDealer") ?? 0) > 0).length, openOffers: th.docs.filter((t) => t.get("offer.status") === "OPEN").length,
      disputes: orders.filter((o) => o.status === "DISPUTED").length, views: vs.docs.reduce((s, v) => s + (v.get("views") ?? 0), 0) },
    salesThisMonthMinor: soldMonth.reduce((s, o) => s + (o.settlement?.vehicleMinor ?? 0) + (o.settlement?.dealerServicesMinor ?? 0), 0),
    commissionThisMonthMinor: soldMonth.reduce((s, o) => s + (o.settlement?.platformMinor ?? 0), 0),
    netThisMonthMinor: soldMonth.reduce((s, o) => s + (o.settlement?.netMinor ?? 0), 0),
    attention: attention.slice(0, 30), recentOrders: orders.slice(0, 10).map((o) => orderSummary(o.id, o)),
  };
});

/* ================================================================== scheduler */

/** Every 15 minutes: offer and price-lock expiry, reservation expiry, pending payment checks, acceptance reminders. */
export const scheduled_auto = onSchedule({ schedule: "every 15 minutes", secrets: PAY.secrets }, async () => { await autoTick(); });

export async function autoTick(t = now()) {
  const out = { offersExpired: 0, locksLapsed: 0, reservationsExpired: 0, overdue: 0, paymentsChecked: 0, paymentsTimedOut: 0, reminders: 0 };
  const offers = await A.threads().where("offer.status", "==", "OPEN").where("offer.expiresAtMs", "<", t).limit(300).get();
  for (const d of offers.docs) {
    await d.ref.update({ "offer.status": "EXPIRED", offers: FieldValue.arrayUnion({ ...d.get("offer"), status: "EXPIRED", closedAtMs: t }), updatedAtMs: t });
    await notify(d.get("offer.by") === "BUYER" ? d.get("buyerUid") : d.get("dealerUid"), "Offer expired", `Your offer on ${d.get("vehicleTitle")} expired without a reply.`, "AUTO_OFFER", `selo://cars/thread/${d.id}`).catch(() => undefined);
    out.offersExpired++;
  }
  const locks = await A.threads().where("status", "==", "ACCEPTED").where("accepted.lockedUntilMs", "<", t).limit(300).get();
  for (const d of locks.docs) { await d.ref.update({ status: "OPEN", accepted: null, lockLapsedAtMs: t }); out.locksLapsed++; }
  const due = await A.orders().where("status", "in", ["RESERVED", "PART_PAID"]).where("reservationUntilMs", "<", t).limit(200).get();
  for (const d of due.docs) {
    const o = d.data();
    if (o.pendingRef) { const p = (await A.payment(d.id, o.pendingRef).get()).data(); if (p?.status === "PENDING") continue; }
    if (o.receivedMinor === 0) { if (await refundOrder(d.id, "The reservation expired before any payment was made.", "system", "EXPIRED", ["RESERVED"])) out.reservationsExpired++; continue; }
    const moved = await db.runTransaction(async (tx) => { const cur = (await tx.get(d.ref)).data()!; if (cur.status !== "PART_PAID" || cur.reservationUntilMs >= t) return false;
      moveOrder(tx, d.id, "PART_PAID", "PAYMENT_OVERDUE", {}, "system", "PAYMENT_OVERDUE"); return true; });
    if (moved) {
      out.overdue++;
      await notify(o.buyerUid, "Payment overdue", `Your reservation of ${o.vehicleTitle} has run out. Pay the balance now or ask the dealer for more time. Your payments are safe in escrow.`, "AUTO_OVERDUE", dl(d.id)).catch(() => undefined);
      await notify(o.dealerUid, "Payment overdue", `${o.number}: ${money(o.receivedMinor, o.currency)} of ${money(o.totalMinor, o.currency)} paid. Extend the reservation or release it (the buyer is refunded).`, "AUTO_OVERDUE", dl(d.id)).catch(() => undefined);
    }
  }
  const pend = await db.collectionGroup("payments").where("kind", "==", "vehicle").where("status", "==", "PENDING").where("createdAtMs", "<", t - 5 * 60_000).limit(200).get();
  for (const p of pend.docs) {
    if (!REF_RE.test(p.id)) continue;
    out.paymentsChecked++;
    const st = await lipila.status("collection", p.id).catch(() => null);
    if (st && (isSuccessful(st.status) || isFailed(st.status))) { await onVehiclePayment(p.id, isSuccessful(st.status), st.status, st.message); continue; }
    if (t - p.get("createdAtMs") > 2 * 3_600_000) {
      // Not final after 2 hours: stop blocking new payments. If it later succeeds, the callback still credits it (or refunds any excess).
      await db.runTransaction(async (tx) => {
        const cur = (await tx.get(p.ref)).data(); if (cur?.status !== "PENDING") return;
        const o = (await tx.get(A.order(cur.orderId))).data();
        tx.update(p.ref, { status: "TIMEOUT", timedOutAtMs: t });
        if (o?.pendingRef === p.id) tx.update(A.order(cur.orderId), { pendingRef: null });
      });
      out.paymentsTimedOut++;
    }
  }
  const handovers = await A.orders().where("status", "==", "HANDOVER_STARTED").limit(200).get();
  for (const d of handovers.docs) {
    const since = t - (d.get("handoverStartedAtMs") ?? t);
    if (since > 24 * 3_600_000 && !d.get("acceptReminderAtMs")) {
      await notify(d.get("buyerUid"), "Have you inspected the car?", "Accept it in the app when you're happy, or report a problem. Your money stays in escrow until then.", "AUTO_REMINDER", dl(d.id)).catch(() => undefined);
      await d.ref.update({ acceptReminderAtMs: t }); out.reminders++;
    }
  }
  const stale = await A.requests().where("status", "==", "OPEN").where("expiresAtMs", "<", t).limit(200).get();
  for (const r of stale.docs) await r.ref.update({ status: "EXPIRED" });
  await db.doc("autoStats/scheduler").set({ lastRunAtMs: t, last: out }, { merge: true });
  return out;
}

void createHash;
