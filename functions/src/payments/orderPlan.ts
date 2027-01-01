/**
 * Marketplace orders paid in several mobile money payments, and cars or property bought through the marketplace
 * (docs/PART_PAYMENTS.md). Built on the car purchase rules (auto/): the server decides every amount, one payment is
 * awaited at a time, callbacks are applied once, and all money is HELD until the total is reached.
 *
 *  - While part-paid the order stays INITIATED, so no app, job or rider can treat it as paid: no dispatch, no handover,
 *    no code. Progress is on `payPlan`; each payment is orders/{id}/payments/{ref} (server only).
 *  - Fully paid delivered goods continue as any paid order. The seller is credited when the buyer's delivery code is
 *    verified at the door (releaseRule BUYER_CODE), not at pickup; the same code pays the rider.
 *  - Fully paid cars and property (fulfilment "handover") have no rider: the seller starts the handover, the buyer gets a
 *    6-digit release code, and the seller is credited once by entering it.
 */
import { FieldValue, Timestamp, type DocumentData, type Transaction } from "firebase-admin/firestore";
import { HttpsError, type CallableRequest } from "firebase-functions/v2/https";
import { logger } from "firebase-functions/v2";
import { onCall } from "../activity";
import { DELIVERY_CODE_SECRET, LIPILA_API_KEY, SMS_SECRETS, db, loadConfig, type PlatformConfig } from "../config";
import { collectionFailureReason, network, normaliseMsisdn, operatorLabel, split } from "../domain";
import { expireCopy } from "../codeCopies";
import { creditSellerInTx, postJournal, releaseGuard, writeLedger, type JournalLine } from "../ledger";
import { isFailed, isSuccessful, lipila } from "../lipila";
import { sellerCutInTx, sellerFeeMode } from "../payouts/withdrawalFees";
import { notify, requireUser, str } from "../util";
import { formatMoney } from "../country/commerce";
import { splitInstallments } from "../auto/core";
import { MIN_PART_MINOR, legsFor, nextPart, paymentLimit, planPreview, refundByWallet, smsNet } from "./partPay";

const now = () => Date.now();
const orderRef = (id: string) => db.doc(`orders/${id}`);
const payRef = (id: string, ref: string) => db.doc(`orders/${id}/payments/${ref}`);
const codeRef = (id: string) => db.doc(`orders/${id}/releaseCode/current`);
const REF_RE = /^SELO-ORP-(SNC-\d+)-(\d{1,3})$/;
const PENDING_GRACE_MS = 10 * 60_000; // as for cars: a new payment can't start while one this recent awaits approval
export const CODE_RULES = { expiryHours: 24, maxAttempts: 3, maxIssues: 5 }; // the car handover code's rules
const dl = (id: string) => `selo://orders/${id}`, sellerDl = (id: string) => `selo://seller/orders/${id}`;
const cur = (o: DocumentData) => String(o.currency ?? "ZMW");
const titleOf = (o: DocumentData) => (o.items ?? []).map((i: { title: string }) => i.title).join(", ").slice(0, 90) || "your order";

/* ================================================================== limits */

/** The per-payment limit for a country and wallet (null = none set for that country, so orders keep one payment). */
export async function limitFor(countryCode: string, msisdn: string | null, cfg?: PlatformConfig): Promise<number | null> {
  const country = countryCode === "ZM" ? null : (await db.doc(`countryCommerce/${countryCode}`).get()).data();
  return paymentLimit(countryCode, msisdn ? network(msisdn) : null, (cfg ?? await loadConfig()) as any, country as any);
}

/** Property keeps its legal gate on every route: no money is taken until the country's escrow partner is confirmed. */
export async function handoverGate(kind: "car" | "property" | null, countryCode: string): Promise<string | null> {
  if (kind !== "property") return null;
  const [{ reConfig }, { countryCfg }] = await Promise.all([import("../realestate/store"), import("../realestate/core")]);
  const c = countryCfg(await reConfig(), countryCode);
  return c.paymentsEnabled && c.escrow.confirmed ? null : "Property can't be paid for in the app in this country yet. Contact the seller to arrange a viewing. Nothing has been charged.";
}

/** Hours a buyer has to finish paying in parts: cars and property get longer. Both are set in Fees & config. */
export const planHours = (cfg: PlatformConfig, kind: "car" | "property" | null) => {
  const [v, standard] = kind ? [Number(cfg.partPayHandoverHours), 168] : [Number(cfg.partPayHours), 72];
  return Number.isFinite(v) && v >= 1 ? v : standard;
};
export const newPlan = (totalMinor: number, limitMinor: number | null, hours: number) => ({ totalMinor, receivedMinor: 0, remainingMinor: totalMinor, limitMinor,
  payments: planPreview(totalMinor, limitMinor).payments, confirmed: 0, nextMinor: nextPart(totalMinor, 0, limitMinor), minMinor: MIN_PART_MINOR, status: "OPEN", pending: null, seq: 0,
  history: [] as { seq: number; amountMinor: number; atMs: number }[], hours, deadlineMs: now() + hours * 3_600_000, openUntilMs: now() + hours * 3_600_000 });

/* ================================================================== stock while part-paid */

type Item = { listingId: string; qty: number; variantId?: string; title?: string };
/**
 * Holds the items for this order. Reads now (call before the transaction's other writes), returns the writer. Counted
 * stock goes down when the order is placed; a car or property is held for this buyer only. Released if the order closes.
 */
export async function holdStockInTx(tx: Transaction, orderId: string, items: Item[], handover: boolean): Promise<() => void> {
  const ids = [...new Set(items.map((i) => i.listingId))];
  const snaps = new Map((await Promise.all(ids.map((i) => tx.get(db.doc(`listings/${i}`))))).map((s) => [s.id, s]));
  const { moveVariantStock, variantSummary } = await import("../fashion/variants");
  const upd = new Map<string, Record<string, unknown>>();
  for (const i of items) {
    const l = snaps.get(i.listingId)?.data();
    if (!l || l.status !== "live") throw new HttpsError("failed-precondition", "An item is no longer available.");
    const u = upd.get(i.listingId) ?? {};
    if (handover) {
      if (l.escrowHold?.orderId && l.escrowHold.orderId !== orderId) throw new HttpsError("failed-precondition", `Another buyer is paying for "${l.title}" right now. Try again later in case it becomes available.`);
      u.escrowHold = { orderId, atMs: now() };
    }
    if (i.variantId && Array.isArray(l.variants) && l.variants.length) {
      const m = moveVariantStock((u.variants as any) ?? l.variants, i.variantId, -i.qty);
      if (!m.found || m.shortfall > 0) throw new HttpsError("failed-precondition", `"${l.title}" doesn't have enough stock left.`);
      Object.assign(u, { variants: m.variants, ...variantSummary(m.variants) });
    } else if (l.stockTracked === true) {
      const left = Number(u.stock ?? l.stock ?? 0) - i.qty;
      if (left < 0) throw new HttpsError("failed-precondition", `"${l.title}" doesn't have enough stock left.`);
      u.stock = left;
    }
    upd.set(i.listingId, u);
  }
  return () => { for (const [id, u] of upd) if (Object.keys(u).length) tx.update(db.doc(`listings/${id}`), { ...u, updatedAt: FieldValue.serverTimestamp() }); };
}
/** Gives held items back (an order that closed before it was fully paid). Reads now, returns the writer. */
async function freeStockInTx(tx: Transaction, orderId: string, o: DocumentData): Promise<() => void> {
  if (o.stockHeld !== true) return () => undefined;
  const items = (o.items ?? []) as Item[];
  const snaps = new Map((await Promise.all([...new Set(items.map((i) => i.listingId))].map((i) => tx.get(db.doc(`listings/${i}`))))).map((s) => [s.id, s]));
  const { moveVariantStock, variantSummary } = await import("../fashion/variants");
  const upd = new Map<string, Record<string, unknown>>();
  for (const i of items) {
    const l = snaps.get(i.listingId)?.data(); if (!l) continue;
    const u = upd.get(i.listingId) ?? {};
    if (l.escrowHold?.orderId === orderId) u.escrowHold = null;
    if (i.variantId && Array.isArray(l.variants) && l.variants.length) {
      const m = moveVariantStock((u.variants as any) ?? l.variants, i.variantId, i.qty);
      if (m.found) Object.assign(u, { variants: m.variants, ...variantSummary(m.variants) });
    } else if (l.stockTracked === true) u.stock = Number(u.stock ?? l.stock ?? 0) + i.qty;
    upd.set(i.listingId, u);
  }
  return () => { for (const [id, u] of upd) if (Object.keys(u).length) tx.update(db.doc(`listings/${id}`), { ...u, updatedAt: FieldValue.serverTimestamp() }); };
}

/* ================================================================== paying */

/** Starts the next payment. One at a time; the amount is the server's (the buyer may ask for less, never for more). */
export async function startPayment(id: string, uid: string, wallet: string, asked: number | null, cfg?: PlatformConfig) {
  const o0 = (await orderRef(id).get()).data();
  if (!o0 || o0.buyerUid !== uid) throw new HttpsError("not-found", "Order not found.");
  if (!o0.payPlan) throw new HttpsError("failed-precondition", "This order is paid in one payment.");
  const cc = String(o0.countryCode ?? "ZM");
  const { parseInternationalMobile } = await import("../phone");
  if ((wallet.startsWith("+260") ? "ZM" : parseInternationalMobile(wallet)?.country ?? null) !== cc) throw new HttpsError("failed-precondition", "Pay with a mobile money number from the seller's country.");
  const closed = await handoverGate(o0.handover?.kind ?? null, cc);
  if (closed) throw new HttpsError("failed-precondition", closed);
  const limit = await limitFor(cc, wallet, cfg);
  const { ref, amount } = await db.runTransaction(async (tx) => {
    const o = (await tx.get(orderRef(id))).data()!, p = o.payPlan;
    if (o.state !== "INITIATED") throw new HttpsError("failed-precondition", ["CANCELLED", "REFUNDED"].includes(o.state) ? "This order was closed. Place it again if you still want it." : "This order is fully paid.");
    if (p.pending) {
      const last = (await tx.get(payRef(id, p.pending.ref))).data();
      if (last?.status === "PENDING" && now() - last.createdAtMs < PENDING_GRACE_MS) throw new HttpsError("failed-precondition", "Approve the payment on your phone first (or wait a few minutes if it didn't arrive).");
    }
    const least = Math.min(p.remainingMinor, MIN_PART_MINOR);
    if (asked !== null && (!Number.isFinite(asked) || asked < least)) throw new HttpsError("invalid-argument", `The smallest payment is ${formatMoney(least, cur(o))}.`);
    const amount = nextPart(p.totalMinor, p.receivedMinor, limit, asked);
    if (amount <= 0) throw new HttpsError("failed-precondition", "Nothing left to pay.");
    const seq = Number(p.seq ?? 0) + 1;
    if (seq > 999) throw new HttpsError("resource-exhausted", "Too many payment attempts on this order. Contact support.");
    const ref = `SELO-ORP-${id}-${seq}`;
    tx.create(payRef(id, ref), { kind: "order", ref, seq, orderId: id, amountMinor: amount, msisdn: wallet, network: network(wallet), status: "PENDING", currency: cur(o), createdAtMs: now(), by: uid });
    tx.update(orderRef(id), { "payPlan.seq": seq, "payPlan.pending": { ref, amountMinor: amount, atMs: now() }, paymentStatus: "PENDING", paymentFailure: null, walletMsisdn: wallet,
      lipilaCollectionRef: ref, lipilaRef: ref, [`attemptWallets.${ref}`]: wallet, updatedAt: FieldValue.serverTimestamp() });
    return { ref, amount };
  });
  const r = await lipila.collect(ref, amount, wallet, `SeloNaChipa order ${id}`, cur(o0)).catch(() => ({ ok: false, status: 0 }));
  if (!r.ok) {
    const msg = `${operatorLabel(wallet)} couldn't start the payment. Nothing was charged. Try again or pay with another number.`;
    await failPayment(id, ref, "not_started", msg);
    return { ref, amountMinor: amount, started: false, message: msg };
  }
  await orderRef(id).update({ collectionRequestStatus: "SENT" });
  return { ref, amountMinor: amount, started: true, message: `Approve ${formatMoney(amount, cur(o0))} on your phone.` };
}

async function failPayment(id: string, ref: string, failure: string, message: string) {
  return db.runTransaction(async (tx) => {
    const [os, ps] = await Promise.all([tx.get(orderRef(id)), tx.get(payRef(id, ref))]);
    const o = os.data(), p = ps.data();
    if (!o || !p || !["PENDING", "TIMEOUT"].includes(p.status)) return null;
    tx.update(ps.ref, { status: "FAILED", failure: failure.slice(0, 40), failedAtMs: now() });
    if (o.payPlan?.pending?.ref !== ref || o.state !== "INITIATED") return null;
    tx.update(os.ref, { "payPlan.pending": null, paymentStatus: "FAILED", paymentFailure: message, updatedAt: FieldValue.serverTimestamp() });
    return { buyerUid: o.buyerUid as string };
  });
}

/**
 * Provider result for SELO-ORP-{order}-{n}. Credited once whatever the order callbacks arrive in: a repeat finds the
 * payment already CONFIRMED. More than the balance, or money for a closed order, goes back to the paying wallet.
 */
export async function onOrderPayment(reference: string, ok: boolean, status: string, message?: string) {
  const m = REF_RE.exec(reference);
  if (!m) { logger.warn("order payment: unknown reference", { reference }); return; }
  const id = m[1];
  if (!ok) {
    const p = (await payRef(id, reference).get()).data();
    if (!p) return;
    const reason = collectionFailureReason(status, message, p.msisdn);
    const hit = await failPayment(id, reference, String(status), reason);
    if (hit) await notify(hit.buyerUid, "Payment didn't go through", `${reason} Nothing was charged for this payment. Open the order to try again.`, "PAYMENT_FAILED", dl(id));
    return;
  }
  const { lockPaidInTx, afterPaid } = await import("../escrow");
  const cfg = await loadConfig();
  const out = await db.runTransaction(async (tx) => {
    const [os, ps] = await Promise.all([tx.get(orderRef(id)), tx.get(payRef(id, reference))]);
    const o = os.data(), p = ps.data();
    if (!o || !p) return { kind: "unknown" as const };
    if (["CONFIRMED", "REFUND_DUE"].includes(p.status)) return { kind: "duplicate" as const };
    const limit = await limitFor(String(o.countryCode ?? "ZM"), p.msisdn, cfg);
    const amount = Number(p.amountMinor), plan = o.payPlan;
    const open = o.state === "INITIATED";
    const applied = open ? Math.min(amount, Math.max(0, plan.totalMinor - plan.receivedMinor)) : 0;
    const excess = amount - applied, received = plan.receivedMinor + applied, funded = open && received >= plan.totalMinor;
    postJournal(tx, { key: `opay_${reference}`, category: "order_payment", currency: cur(o), ref: id, lines: [{ account: "asset:payments_clearing", debitMinor: amount },
      { account: "liability:escrow:order", creditMinor: applied }, { account: "liability:refunds_due", creditMinor: excess }] });
    if (applied > 0) {
      for (const [leg, a] of legsFor(o, plan.receivedMinor, applied)) writeLedger(tx, { kind: "order", orderId: id, type: "HELD", leg, party: "escrow", amountNgwee: a, ref: reference, partyUid: o.buyerUid, note: `payment ${p.seq}` });
      tx.set(db.collection(`escrowLedger/${id}/entries`).doc(), { type: "credit", leg: "collection", party: "escrow", amountNgwee: applied, lipilaRef: reference, at: FieldValue.serverTimestamp() });
    }
    let refs: Queued[] = [];
    if (excess > 0) {
      writeLedger(tx, { kind: "order", orderId: id, type: "HELD", leg: "excess_refund", party: "escrow", amountNgwee: excess, ref: reference, partyUid: o.buyerUid });
      writeLedger(tx, { kind: "order", orderId: id, type: "REFUNDED", leg: "excess_refund", party: "payer", partyUid: o.buyerUid, amountNgwee: excess, ref: reference, note: open ? "more than the balance" : "the order was already closed or paid" });
      refs = queueRefundsInTx(tx, id, o, `SELO-REF-${reference}`, "duplicate_refund", [[p.msisdn, excess]], limit);
    }
    tx.update(ps.ref, { status: applied > 0 ? "CONFIRMED" : "REFUND_DUE", appliedMinor: applied, excessMinor: excess, confirmedAtMs: now(), providerStatus: String(status).slice(0, 40) });
    if (applied > 0) {
      const mine = plan.pending?.ref === reference;
      const remaining = plan.totalMinor - received;
      const planUpd = { "payPlan.receivedMinor": received, "payPlan.remainingMinor": remaining, "payPlan.confirmed": FieldValue.increment(1),
        "payPlan.nextMinor": nextPart(plan.totalMinor, received, limit), "payPlan.history": FieldValue.arrayUnion({ seq: p.seq, amountMinor: applied, atMs: now() }),
        ...(mine || funded ? { "payPlan.pending": null } : {}) };
      if (funded) {
        lockPaidInTx(tx, id, o, reference, { ...planUpd, "payPlan.status": "PAID", "payPlan.openUntilMs": FieldValue.delete(), fundedAt: FieldValue.serverTimestamp() });
      } else tx.update(os.ref, { ...planUpd, ...(mine || !plan.pending ? { paymentStatus: "PART_PAID", paymentFailure: null } : {}), partPaid: true, updatedAt: FieldValue.serverTimestamp() });
    }
    return { kind: "ok" as const, o, p, applied, excess, funded, received, refs, first: plan.receivedMinor === 0 };
  });
  if (out.kind === "unknown") logger.warn("order payment: no such payment", { reference });
  if (out.kind === "duplicate") { await resume(id); return; }
  if (out.kind !== "ok") return;
  const { o, p, applied, excess, funded, received } = out;
  await sendRefunds(out.refs);
  if (excess > 0) await notify(o.buyerUid, "Extra payment returned", `${formatMoney(excess, cur(o))} was more than order ${id} needed and is on its way back to your wallet.`, "REFUND", dl(id));
  if (applied > 0) await (await import("./receipts")).issueReceipt({ reference, kind: "order", refId: id, payerUid: o.buyerUid, payerName: o.buyerName ?? "", payerMsisdn: o.buyerMsisdn ?? "",
    onBehalfOf: { type: o.agentUid ? "agent" : "seller", name: o.sellerName || "the seller", uid: o.sellerUid, via: "Selo Escrow" },
    lines: [{ label: `Order ${id} · payment ${p.seq} · ${titleOf(o)} (held in Selo Escrow, ${formatMoney(received, cur(o))} of ${formatMoney(o.payPlan.totalMinor, cur(o))} paid)`, amountNgwee: applied, onBehalfOf: o.sellerName || "the seller" }],
    totalNgwee: applied, walletMsisdn: p.msisdn, currency: cur(o) }).catch((e) => logger.warn("receipt failed", id, String(e)));
  if (funded) { await afterPaid(id, (await orderRef(id).get()).data()!, reference, { plan: true }); return; }
  if (applied > 0) {
    const left = formatMoney(o.payPlan.totalMinor - received, cur(o));
    await notify(o.buyerUid, "Payment received", `${formatMoney(received, cur(o))} of ${formatMoney(o.payPlan.totalMinor, cur(o))} paid for order ${id}. ${left} left. Your money is held in Selo Escrow.`, "PAYMENT_CONFIRMED", dl(id));
    if (out.first) await notify(o.sellerUid, "Order part-paid, not yet released", `${titleOf(o)}: the buyer is paying in parts. Don't send or hand it over yet; we'll tell you when it's fully paid.`, "ORDER_PART_PAID", sellerDl(id));
  }
}
/** A callback that failed after the money was locked (e.g. a notification error) is retried: finish what wasn't done. */
async function resume(id: string) {
  const o = (await orderRef(id).get()).data();
  if (o?.state === "ESCROW_LOCKED" && o.payPlan?.status === "PAID" && !o.afterPaidAtMs && now() - (o.fundedAt?.toMillis?.() ?? now()) > 2 * 60_000) await (await import("../escrow")).afterPaid(id, o, o.paidRef, { plan: true });
}

/* ================================================================== refunds and closing */

type Queued = { ref: string; leg: string; uid: string; amount: number; msisdn: string; orderId: string; currency: string };
/**
 * Refund payouts, each within the per-payment limit. The payout records are written in the same transaction as the
 * refund itself, already due for the retry job, so a crash before sending can never lose one.
 */
export function queueRefundsInTx(tx: Transaction, orderId: string, o: DocumentData, baseRef: string, leg: string, wallets: [string, number][], limit: number | null): Queued[] {
  const out: Queued[] = [];
  for (const [msisdn, total] of wallets) for (const amount of splitInstallments(total, limit ?? total)) {
    const ref = `${baseRef}-${out.length + 1}`;
    tx.create(db.doc(`payouts/${ref}`), { ref, leg, uid: o.buyerUid, amountNgwee: amount, msisdn, orderId, currency: cur(o), status: "FAILED_RETRY", attempts: 0, nextAttemptAt: Timestamp.fromMillis(now() + 3 * 60_000), createdAt: FieldValue.serverTimestamp() });
    out.push({ ref, leg, uid: o.buyerUid, amount, msisdn, orderId, currency: cur(o) });
  }
  return out;
}
export async function sendRefunds(list: Queued[]) {
  if (!list.length) return;
  const { disburse } = await import("../escrow");
  for (const q of list) await disburse(q.ref, q.leg, q.uid, q.amount, q.msisdn, q.orderId, { currency: q.currency }).catch((e) => logger.error("refund send", q.ref, String(e)));
}
export async function confirmedPayments(tx: Transaction, id: string) {
  const s = await tx.get(db.collection(`orders/${id}/payments`).where("status", "==", "CONFIRMED"));
  return s.docs.map((d) => ({ seq: Number(d.get("seq")), msisdn: String(d.get("msisdn")), appliedMinor: Number(d.get("appliedMinor")) }));
}
export const refundJournal = (tx: Transaction, id: string, o: DocumentData, cash: number, credit = 0) => cash + credit > 0 && postJournal(tx, { key: `oref_${id}`, category: "order_refund", currency: cur(o), ref: id,
  lines: [{ account: "liability:escrow:order", debitMinor: cash + credit }, { account: "liability:refunds_due", creditMinor: cash }, { account: "liability:growth_rewards", creditMinor: credit }] });

/** Closes an order that isn't fully paid: everything received goes back, held stock is released. Runs once. */
export async function closePlan(id: string, a: { by: string; code: string; reason: string; only?: (o: DocumentData) => boolean }): Promise<{ refundedMinor: number; o: DocumentData } | null> {
  const cfg = await loadConfig();
  const out = await db.runTransaction(async (tx) => {
    const o = (await tx.get(orderRef(id))).data();
    if (!o?.payPlan || o.state !== "INITIATED" || (a.only && !a.only(o))) return null;
    const pays = await confirmedPayments(tx, id);
    const free = await freeStockInTx(tx, id, o);
    const amount = Number(o.payPlan.receivedMinor ?? 0);
    const limit = await limitFor(String(o.countryCode ?? "ZM"), o.walletMsisdn ?? null, cfg);
    free();
    tx.update(orderRef(id), { state: "CANCELLED", "timeline.CANCELLED": FieldValue.serverTimestamp(), cancelReason: a.reason, cancelCode: a.code, cancelledBy: a.by, cancelledAt: FieldValue.serverTimestamp(),
      paymentStatus: amount > 0 ? "REFUNDED" : "FAILED", paymentFailure: null, "payPlan.status": "CLOSED", "payPlan.pending": null, "payPlan.nextMinor": 0, "payPlan.refundedMinor": amount, "payPlan.openUntilMs": FieldValue.delete(),
      stockHeld: false, ...(amount > 0 ? { escrowStatus: "REFUNDED" } : {}), updatedAt: FieldValue.serverTimestamp() });
    if (amount <= 0) return { o, amount, refs: [] as Queued[] };
    writeLedger(tx, { kind: "order", orderId: id, type: "REFUNDED", leg: "refund", party: "payer", partyUid: o.buyerUid, amountNgwee: amount, by: a.by, note: a.reason });
    refundJournal(tx, id, o, amount);
    return { o, amount, refs: queueRefundsInTx(tx, id, o, `SELO-REF-${id}`, "refund", refundByWallet(amount, pays), limit) };
  });
  if (!out) return null;
  await sendRefunds(out.refs);
  const { o, amount } = out;
  await (await import("../pickupSms")).releaseCoupon(o.pickupSms?.couponCode, id);
  await notify(o.buyerUid, amount > 0 ? "Order closed and refunded" : "Order closed", `${a.reason} ${amount > 0 ? `${formatMoney(amount, cur(o))} is on its way back to your mobile money.` : "Nothing was charged."}`, "ORDER_CANCELLED", dl(id));
  if (amount > 0) await notify(o.sellerUid, "Part-paid order closed", `${titleOf(o)} (${id}): ${a.reason} The buyer is being refunded and the item is available again.`, "ORDER_CANCELLED", sellerDl(id));
  return { refundedMinor: amount, o };
}

/** Every 10 minutes: unanswered payments, reminders, overdue part-paid orders and their refund. */
export async function orderPlanTick(t = now()) {
  const cfg = await loadConfig();
  const grace = Math.max(0, Number(cfg.partPayGraceHours ?? 24)) * 3_600_000;
  const out = { checked: 0, timedOut: 0, reminded: 0, overdue: 0, closed: 0 };
  const pend = await db.collectionGroup("payments").where("kind", "==", "order").where("status", "==", "PENDING").where("createdAtMs", "<", t - 5 * 60_000).limit(200).get();
  for (const p of pend.docs) {
    if (!REF_RE.test(p.id)) continue;
    out.checked++;
    const st = await lipila.status("collection", p.id).catch(() => null);
    if (st && (isSuccessful(st.status) || isFailed(st.status))) { await onOrderPayment(p.id, isSuccessful(st.status), st.status, st.message ?? undefined); continue; }
    if (t - Number(p.get("createdAtMs")) <= 2 * 3_600_000) continue;
    // No answer after 2 hours: stop blocking a new payment. If it succeeds later it is still credited (or returned).
    await db.runTransaction(async (tx) => {
      const [ps, os] = await Promise.all([tx.get(p.ref), tx.get(orderRef(p.get("orderId")))]);
      if (ps.get("status") !== "PENDING") return;
      tx.update(p.ref, { status: "TIMEOUT", timedOutAtMs: t });
      if (os.get("payPlan.pending.ref") === p.id) tx.update(os.ref, { "payPlan.pending": null, paymentStatus: Number(os.get("payPlan.receivedMinor") ?? 0) > 0 ? "PART_PAID" : "FAILED", paymentFailure: "The last payment wasn't approved in time. Try again." });
    });
    out.timedOut++;
  }
  const due = await db.collection("orders").where("payPlan.openUntilMs", "<", t + 24 * 3_600_000).limit(300).get();
  for (const d of due.docs) {
    const o = d.data(), p = o.payPlan;
    if (o.state !== "INITIATED" || !(p.receivedMinor > 0)) continue; // never paid: closed by scheduled_cancelUnpaid
    const left = formatMoney(p.remainingMinor, cur(o));
    if (p.deadlineMs > t) {
      if (p.remindedForMs !== p.deadlineMs) {
        await d.ref.update({ "payPlan.remindedForMs": p.deadlineMs }); out.reminded++;
        await notify(o.buyerUid, "Finish paying for your order", `${left} is left on order ${d.id} (${titleOf(o)}). Pay within 24 hours to keep it. Your payments are safe in escrow.`, "ORDER_PAY_REMINDER", dl(d.id));
      }
    } else if (t < p.deadlineMs + grace) {
      if (p.status !== "OVERDUE") {
        await d.ref.update({ "payPlan.status": "OVERDUE" }); out.overdue++;
        const h = Math.round(grace / 3_600_000);
        await notify(o.buyerUid, "Payment overdue", `Pay the last ${left} on order ${d.id} within ${h} hours, or ask the seller for more time. After that the order closes and all your money is refunded.`, "ORDER_PAY_OVERDUE", dl(d.id));
        await notify(o.sellerUid, "Buyer's payment is overdue", `${titleOf(o)} (${d.id}): ${formatMoney(p.receivedMinor, cur(o))} of ${formatMoney(p.totalMinor, cur(o))} paid. You can give the buyer more time. Otherwise it closes in ${h} hours and the buyer is refunded.`, "ORDER_PAY_OVERDUE", sellerDl(d.id));
      }
    } else if (!(p.pending && t - p.pending.atMs < PENDING_GRACE_MS)) { // a payment being approved right now is allowed to finish
      if (await closePlan(d.id, { by: "system", code: "PART_PAYMENT_EXPIRED", reason: "The order wasn't fully paid in time.",
        only: (c) => c.payPlan.deadlineMs + grace <= t && !(c.payPlan.pending && t - c.payPlan.pending.atMs < PENDING_GRACE_MS) })) out.closed++;
    }
  }
  return out;
}

/* ================================================================== handover and the buyer's release code */

const fullyPaid = (o: DocumentData) => o.state === "ESCROW_LOCKED" && (!o.payPlan || (o.payPlan.status === "PAID" && o.payPlan.receivedMinor >= o.payPlan.totalMinor));
async function hashOf(id: string, code: string) {
  const [{ codeSecret }, { hashCode }] = await Promise.all([import("../deliveryConfirmation"), import("../parcel-rules")]);
  return hashCode(codeSecret(), `order-release:${id}`, code);
}

/** Sends the buyer's code (SMS, and in the app): the same one while it is still valid, otherwise a new one. Only its hash and a sealed copy for the buyer's own screen are stored. */
export async function issueReleaseCode(id: string, by: "seller" | "buyer", uid: string) {
  const { newCode6, seal, unseal } = await import("../auto/commerce");
  const fresh = newCode6(), freshHash = await hashOf(id, fresh), freshUntil = now() + CODE_RULES.expiryHours * 3_600_000;
  const { o, code, expiresAtMs } = await db.runTransaction(async (tx) => {
    const [os, cs] = await Promise.all([tx.get(orderRef(id)), tx.get(codeRef(id))]);
    const o = os.data(), c = cs.data();
    if (!o || (by === "seller" ? o.sellerUid : o.buyerUid) !== uid) throw new HttpsError("not-found", "Order not found.");
    if (o.fulfilment !== "handover") throw new HttpsError("failed-precondition", "This order is delivered by a rider. The buyer gives the rider the delivery code.");
    if (!fullyPaid(o)) throw new HttpsError("failed-precondition", o.state === "INITIATED" ? "The buyer hasn't paid in full yet. Don't hand anything over." : o.state === "DISPUTED" ? "A problem was reported. SeloNaChipa is reviewing this order." : "This order isn't waiting for a handover.");
    if (by === "buyer" && !o.handover?.startedAtMs) throw new HttpsError("failed-precondition", "Your code is sent when the seller starts the handover.");
    if (by === "seller" && c?.locked) throw new HttpsError("failed-precondition", "The code is locked after too many wrong tries. The buyer can ask for a new one in their order.");
    if ((c?.issues ?? 0) >= CODE_RULES.maxIssues) throw new HttpsError("resource-exhausted", "No more codes can be sent for this order. Contact support.");
    const same = c && !c.used && !c.locked && c.enc && c.expiresAtMs > now() ? unseal(c as any) : null;
    const code = same ?? fresh, expiresAtMs = same ? Number(c!.expiresAtMs) : freshUntil;
    if (same) tx.update(cs.ref, { issues: FieldValue.increment(1) });
    else {
      tx.set(codeRef(id), { hash: freshHash, ...seal(code), expiresAtMs, attempts: 0, locked: false, used: false, issues: (c?.issues ?? 0) + 1, issuedAtMs: now(), by });
      expireCopy(tx, codeRef(id), expiresAtMs, ["enc", "iv", "tag"]);
    }
    tx.update(orderRef(id), { "handover.startedAtMs": o.handover?.startedAtMs ?? now(), "handover.code": { state: "sent", expiresAtMs, attempts: same ? Number(c!.attempts ?? 0) : 0 }, sellerConfirmedAt: o.sellerConfirmedAt ?? FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    return { o, code, expiresAtMs };
  });
  if (o.buyerMsisdn) await (await import("../sms")).sendSms(o.buyerMsisdn, `SeloNaChipa: your release code for order ${id} is ${code}. Give it to the seller ONLY after you have checked and received ${titleOf(o)}. It releases your money.`,
    { eventType: "order_release_code", referenceId: id, sensitive: true }).catch(() => undefined);
  await notify(o.buyerUid, "Your release code", "The seller is ready to hand over. Check everything first, then give the seller your code. It's in your order and was sent by SMS.", "ORDER_RELEASE_CODE", dl(id));
  return { ok: true, codeExpiresAtMs: expiresAtMs };
}

/** The buyer's own code while it is valid. Never available to the seller, an agent or an admin. */
export async function buyerCode(id: string, uid: string) {
  const [os, cs] = await Promise.all([orderRef(id).get(), codeRef(id).get()]);
  if (!os.exists || os.get("buyerUid") !== uid) throw new HttpsError("not-found", "Order not found.");
  const c = cs.data();
  if (!c || c.used || c.locked || c.expiresAtMs <= now() || os.get("state") !== "ESCROW_LOCKED") return { code: null, state: !c ? "not_sent" : c.used ? "used" : c.locked ? "locked" : "expired" };
  const { unseal } = await import("../auto/commerce");
  return { code: unseal(c as any), state: "active", expiresAtMs: c.expiresAtMs };
}

/** Balanced posting for an order's release: everything held leaves escrow to the seller, the rider's side and the platform. */
export function releaseJournal(tx: Transaction, id: string, o: DocumentData, a: { sellerMinor: number; sellerFeeMinor: number; riderMinor?: number; riderFeeMinor?: number; socialMinor?: number; coverMinor?: number; bonusMinor?: number; refundMinor?: number }) {
  const lines: JournalLine[] = [{ account: "liability:escrow:order", debitMinor: Number(o.totalNgwee) + Number(o.growthCreditNgwee ?? 0) }, { account: "expense:hero_bonus", debitMinor: a.bonusMinor ?? 0 },
    { account: "liability:payable:seller", creditMinor: a.sellerMinor }, { account: "liability:payable:rider", creditMinor: a.riderMinor ?? 0 }, { account: "liability:social_fund", creditMinor: a.socialMinor ?? 0 },
    { account: "liability:rider_cover", creditMinor: a.coverMinor ?? 0 }, { account: "liability:refunds_due", creditMinor: a.refundMinor ?? 0 },
    { account: "revenue:order_fees", creditMinor: a.sellerFeeMinor + (a.riderFeeMinor ?? 0) + (o.serviceFeeNgwee ?? 0) + (o.processingFeeNgwee ?? 0) + smsNet(o) }];
  postJournal(tx, { key: `orel_${id}`, category: "order_release", currency: cur(o), ref: id, lines });
}
/** Buyer-paid platform fees leave escrow with the release (they were recorded as platform revenue when paid). */
export function releaseBuyerFees(tx: Transaction, id: string, o: DocumentData, by: string) {
  for (const [leg, a] of [["service_fee", o.serviceFeeNgwee ?? 0], ["processing_fee", o.processingFeeNgwee ?? 0], ["sms_fee", smsNet(o)]] as const)
    if (a > 0) writeLedger(tx, { kind: "order", orderId: id, type: "RELEASED", leg, party: "platform", amountNgwee: a, by });
}

/**
 * Handover release in the caller's transaction (all reads done): escrow → seller's Selo Ledger, once (escrow_releases).
 * A dispute decision may return part of the price to the buyer first; the seller fee applies only to what is released.
 */
function settleInTx(tx: Transaction, id: string, o: DocumentData, cfg: PlatformConfig, a: { by: string; feeMode: "SALE" | "WITHDRAWAL"; guard: boolean; method: string; reason?: string; refund?: { minor: number; pays: { seq: number; msisdn: string; appliedMinor: number }[]; limit: number | null } }) {
  if (a.guard) throw new HttpsError("already-exists", "The money for this order was already released.");
  const back = a.refund?.minor ?? 0;
  if (back > 0 && (back >= o.goodsNgwee || back > o.totalNgwee)) throw new HttpsError("invalid-argument", "To return the whole price, choose a full refund.");
  const d = back > 0 ? { ...o, goodsNgwee: o.goodsNgwee - back } : o;
  const s = split(d.goodsNgwee, 0, o.feeSnapshot);
  const hold = back > 0 || a.reason ? 0 : Number(cfg.sellerDisputeHoldHours ?? 0);
  let deferred = 0;
  if (a.feeMode === "SALE") writeLedger(tx, { kind: "order", orderId: id, type: "RELEASED", leg: "platform_fee", party: "platform", amountNgwee: s.platformFeeNgwee, note: "seller flat fee · handover", by: a.by });
  releaseBuyerFees(tx, id, o, a.by);
  const refs = back > 0 ? queueRefundsInTx(tx, id, o, `SELO-REF-${id}-P`, "refund", refundByWallet(back, a.refund!.pays), a.refund!.limit) : [];
  if (back > 0) writeLedger(tx, { kind: "order", orderId: id, type: "REFUNDED", leg: "refund", party: "payer", partyUid: o.buyerUid, amountNgwee: back, by: a.by, note: a.reason ?? "partial outcome" });
  tx.create(releaseGuard("order", id), { kind: "order", orderId: id, riderUid: null, handover: true, by: a.by, override: !!a.reason, reason: a.reason ?? null, refundMinor: back, at: FieldValue.serverTimestamp() });
  const to = o.state === "DISPUTED" ? "COMPLETED" : "DELIVERED";
  tx.update(orderRef(id), { state: to, [`timeline.${to}`]: FieldValue.serverTimestamp(), ...(to === "COMPLETED" ? { completedAt: FieldValue.serverTimestamp(), completedBy: a.by } : { completeAfter: Timestamp.fromMillis(now() + cfg.disputeWindowHours * 3_600_000) }),
    deliveredAt: FieldValue.serverTimestamp(), escrowStatus: back > 0 ? "PARTLY_REFUNDED" : "RELEASED", riderPayoutStatus: "NONE", verification: { method: a.method, by: a.by }, "handover.code.state": a.method === "release_code" ? "verified" : "overridden",
    ...(back > 0 ? { partRefundNgwee: back } : {}), ...(hold > 0 ? { sellerPayoutStatus: "HELD_DISPUTE_WINDOW", sellerFeeMode: a.feeMode, sellerReleaseAt: Timestamp.fromMillis(now() + hold * 3_600_000) } : {}), updatedAt: FieldValue.serverTimestamp() });
  if (hold <= 0 || a.feeMode === "SALE") deferred = sellerCutInTx(tx, a.feeMode, cutFor(id, d, s.sellerNetNgwee, s.platformFeeNgwee));
  if (hold <= 0) creditSellerInTx(tx, id, d, s.sellerNetNgwee + deferred, { note: "handed over with the buyer's code", by: a.by, platformFeeNgwee: a.feeMode === "SALE" ? s.platformFeeNgwee : 0, commissionDeferredNgwee: deferred });
  const deferAll = a.feeMode === "WITHDRAWAL" ? s.platformFeeNgwee : 0;
  releaseJournal(tx, id, o, { sellerMinor: s.sellerNetNgwee + deferAll, sellerFeeMinor: s.platformFeeNgwee - deferAll, refundMinor: back });
  for (const i of (o.items ?? []) as Item[]) tx.set(db.doc(`listings/${i.listingId}`), { status: "sold", soldAt: FieldValue.serverTimestamp(), escrowHold: null, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  return { creditedMinor: hold > 0 ? 0 : s.sellerNetNgwee + deferred, refs };
}
const cutFor = (id: string, d: DocumentData, net: number, cut: number) => ({ sellerUid: d.sellerUid, kind: "order", orderId: id, key: id, creditedMinor: net, cutMinor: cut, currency: cur(d), countryCode: d.countryCode ?? "ZM",
  revenues: [{ id: `seller_fee_order_${id}`, data: { source: "order_fees", kind: "order", orderId: id, countryCode: d.countryCode ?? "ZM", currency: cur(d), amountNgwee: cut, breakdown: { seller_platform_fee: cut } } }], note: "seller platform fee" });

/** The seller enters the buyer's code: a valid code releases the money, exactly once. */
export async function releaseWithCode(id: string, uid: string, raw: unknown) {
  const code = String(raw ?? "").replace(/\D/g, "");
  if (code.length !== 6) throw new HttpsError("invalid-argument", "Enter the buyer's 6-digit release code.");
  const { sameHash } = await import("../auto/commerce");
  const [hash, cfg, feeMode] = await Promise.all([hashOf(id, code), loadConfig(), sellerFeeMode()]);
  const r = await db.runTransaction(async (tx) => {
    const [os, cs, g] = await Promise.all([tx.get(orderRef(id)), tx.get(codeRef(id)), tx.get(releaseGuard("order", id))]);
    const o = os.data(), c = cs.data();
    if (!o || o.sellerUid !== uid) throw new HttpsError("not-found", "Order not found.");
    if (g.exists) return { ok: true as const, o, creditedMinor: Number(o.sellerCreditNgwee ?? 0), again: true };
    if (o.fulfilment !== "handover" || !fullyPaid(o)) return { ok: false as const, error: o.state === "INITIATED" ? "The buyer hasn't paid in full yet." : "This order isn't waiting for a release code." };
    if (!c || c.used) return { ok: false as const, error: "There's no active code. Start the handover to send the buyer one." };
    if (c.locked) return { ok: false as const, error: "The code is locked after too many wrong tries. The buyer can ask for a new one in their order." };
    if (c.expiresAtMs <= now()) return { ok: false as const, error: "The code has expired. Send the buyer a new one." };
    if (!sameHash(c.hash, hash)) {
      const attempts = (c.attempts ?? 0) + 1, locked = attempts >= CODE_RULES.maxAttempts, left = CODE_RULES.maxAttempts - attempts;
      tx.update(cs.ref, { attempts, locked, lastWrongAtMs: now(), ...(locked ? { enc: null, iv: null, tag: null } : {}) });
      tx.update(os.ref, { "handover.code.attempts": attempts, "handover.code.state": locked ? "locked" : "sent" });
      return { ok: false as const, locked, buyerUid: o.buyerUid as string, error: locked ? "Wrong code. The code is now locked. The buyer can ask for a new one in their order." : `Wrong code. ${left} ${left === 1 ? "try" : "tries"} left.` };
    }
    tx.update(cs.ref, { used: true, usedAtMs: now(), enc: null, iv: null, tag: null });
    const s = settleInTx(tx, id, o, cfg, { by: uid, feeMode, guard: false, method: "release_code" });
    return { ok: true as const, o, creditedMinor: s.creditedMinor, again: false };
  });
  if (!r.ok) {
    if (r.locked) await notify(r.buyerUid!, "Release code locked", "A wrong code was entered too many times. Your money is still in escrow. Ask for a new code in your order if you're with the seller.", "CODE_LOCKED", dl(id));
    throw new HttpsError("failed-precondition", r.error);
  }
  if (!r.again) {
    await notify(r.o.sellerUid, "Payment released", `The buyer's code was accepted. ${r.creditedMinor > 0 ? `${formatMoney(r.creditedMinor, cur(r.o))} for ${titleOf(r.o)} is in your Selo Ledger.` : "Your money is released after the dispute period."}`, "PAYOUT", sellerDl(id));
    await notify(r.o.buyerUid, "Handover complete", `Your payment for ${titleOf(r.o)} was released to ${r.o.sellerName || "the seller"}.`, "DELIVERED", dl(id));
  }
  return { ok: true, creditedMinor: r.creditedMinor };
}

/** SeloNaChipa's decision on a handover order (dispute or audited override): release, or return part and release the rest. */
export async function settleByDecision(id: string, by: string, reason: string, refundMinor = 0) {
  const [cfg, feeMode] = await Promise.all([loadConfig(), sellerFeeMode()]);
  const out = await db.runTransaction(async (tx) => {
    const [os, g] = await Promise.all([tx.get(orderRef(id)), tx.get(releaseGuard("order", id))]);
    const o = os.data();
    if (!o || o.fulfilment !== "handover") throw new HttpsError("not-found", "Order not found.");
    if (!["ESCROW_LOCKED", "DISPUTED"].includes(o.state) || (o.payPlan && o.payPlan.status !== "PAID")) throw new HttpsError("failed-precondition", "This order isn't fully paid, so nothing can be released.");
    const pays = refundMinor > 0 ? await confirmedPayments(tx, id) : [];
    const limit = await limitFor(String(o.countryCode ?? "ZM"), o.walletMsisdn ?? null, cfg);
    return { o, ...settleInTx(tx, id, o, cfg, { by, feeMode, guard: g.exists, method: "admin_decision", reason, refund: refundMinor > 0 ? { minor: refundMinor, pays, limit } : undefined }) };
  });
  await sendRefunds(out.refs);
  await notify(out.o.sellerUid, "Payment released", `${formatMoney(out.creditedMinor, cur(out.o))} for order ${id} is in your Selo Ledger after SeloNaChipa's review.`, "PAYOUT", sellerDl(id));
  await notify(out.o.buyerUid, refundMinor > 0 ? "Partly refunded" : "Order settled", refundMinor > 0 ? `${formatMoney(refundMinor, cur(out.o))} is on its way back to you; the rest went to the seller.` : `Order ${id} was settled after SeloNaChipa's review.`, "REFUND", dl(id));
  return out.creditedMinor;
}

/* ================================================================== callable */

const uidOf = (req: CallableRequest, ...roles: any[]) => requireUser(req, ...roles).uid;
/**
 * One deployed function for all part-payment and handover actions (Cloud Run quota, see autoApi.ts), in the same
 * region as auto_api. Each action does its own ownership and state checks.
 */
const ACTIONS: Record<string, (req: CallableRequest, id: string) => Promise<unknown>> = {
  /** Buyer: pay the next part ({ walletMsisdn, amountNgwee? }). */
  pay: async (req, id) => {
    const wallet = normaliseMsisdn(req.data?.walletMsisdn);
    if (!wallet) throw new HttpsError("invalid-argument", "Enter a valid mobile money number.");
    const r = await startPayment(id, uidOf(req), wallet, req.data?.amountNgwee == null ? null : Math.round(Number(req.data.amountNgwee)));
    if (!r.started) throw new HttpsError("unavailable", r.message);
    return r;
  },
  /** Buyer or seller: stop a part-paid order. Everything received goes back to the buyer. */
  cancel: async (req, id) => {
    const uid = uidOf(req), o = (await orderRef(id).get()).data();
    const buyer = o?.buyerUid === uid;
    if (!o || (!buyer && o.sellerUid !== uid)) throw new HttpsError("not-found", "Order not found.");
    if (!o.payPlan || o.state !== "INITIATED") throw new HttpsError("failed-precondition", o.state === "CANCELLED" ? "This order is already closed." : "This order is fully paid. Report a problem instead if something is wrong.");
    const recent = (c: DocumentData) => c.payPlan.pending && now() - c.payPlan.pending.atMs < PENDING_GRACE_MS;
    if (recent(o)) throw new HttpsError("failed-precondition", "A payment is in progress. Try again in a few minutes.");
    const r = await closePlan(id, { by: uid, code: buyer ? "BUYER_CANCELLED" : "SELLER_CANCELLED", reason: buyer ? "The buyer cancelled the order." : "The seller cancelled the order.", only: (c) => !recent(c) });
    if (!r) throw new HttpsError("failed-precondition", "This order changed. Refresh and try again.");
    return { ok: true, refundedNgwee: r.refundedMinor };
  },
  /** Seller: more time to finish paying ({ hours: 1–168 }), as for cars. */
  extend: async (req, id) => {
    const uid = uidOf(req, "SELLER", "AGENT"), hours = Math.round(Number(req.data?.hours ?? 24));
    if (!(hours >= 1 && hours <= 168)) throw new HttpsError("invalid-argument", "Give 1 to 168 more hours.");
    const { until, buyerUid } = await db.runTransaction(async (tx) => {
      const o = (await tx.get(orderRef(id))).data();
      if (!o || o.sellerUid !== uid) throw new HttpsError("not-found", "Order not found.");
      if (!o.payPlan || o.state !== "INITIATED") throw new HttpsError("failed-precondition", "Only part-paid orders can be given more time.");
      const until = Math.max(now(), o.payPlan.deadlineMs) + hours * 3_600_000;
      tx.update(orderRef(id), { "payPlan.deadlineMs": until, "payPlan.openUntilMs": until, "payPlan.status": "OPEN", "payPlan.extensions": FieldValue.increment(1) });
      return { until, buyerUid: o.buyerUid as string };
    });
    await notify(buyerUid, "More time to pay", `The seller gave you ${hours} more hours to finish paying for order ${id}.`, "ORDER_PAY_EXTENDED", dl(id));
    return { ok: true, deadlineMs: until };
  },
  /** Seller: I'm with the buyer (also sends a new code when the old one expired). */
  startHandover: (req, id) => issueReleaseCode(id, "seller", uidOf(req, "SELLER")),
  /** Buyer: send me a new code (expired or locked). */
  newCode: (req, id) => issueReleaseCode(id, "buyer", uidOf(req)),
  /** Buyer: show my code. */
  code: (req, id) => buyerCode(id, uidOf(req)),
  /** Seller: enter the buyer's code ({ code }). */
  release: (req, id) => releaseWithCode(id, uidOf(req, "SELLER"), req.data?.code),
};
export const ORDER_API_REGION = "europe-west1";
export const order_api = onCall({ region: ORDER_API_REGION, maxInstances: 5, secrets: [...SMS_SECRETS, LIPILA_API_KEY, DELIVERY_CODE_SECRET], timeoutSeconds: 60 }, async (req) => {
  const act = ACTIONS[String(req.data?.action ?? "")];
  if (!act || !Object.hasOwn(ACTIONS, String(req.data?.action))) throw new HttpsError("not-found", "Unknown action.");
  const id = str(req.data?.orderId, "order", 40);
  if (!/^SNC-\d+$/.test(id)) throw new HttpsError("invalid-argument", "Which order?");
  return act(req, id);
});
