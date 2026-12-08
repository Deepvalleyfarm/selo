/**
 * Restaurant Phase 5 — pure finance rules (no I/O, unit-tested):
 *   contract fees applied at checkout, the per-order financial statement, reconciliation exceptions and the
 *   period summary. Every figure comes from the order record, the escrow ledger and payouts — nothing is kept twice.
 */

export interface ContractTerms {
  effectiveFrom: string; commissionPct: number; processingFeePct: number;
  processingFeeParty: "customer" | "restaurant" | "platform"; deliveryFeeParty: "customer" | "restaurant" | "platform";
  defaultDiscountFunding: "restaurant" | "platform"; settlementSchedule: "daily" | "weekly" | "monthly";
}

export interface Quote { goodsNgwee: number; deliveryNgwee: number; serviceFeeNgwee: number; insurancePremiumNgwee: number; processingFeeNgwee: number; totalNgwee: number }

/** Snapshot stored on the order, so later contract changes never alter an order already placed. */
export interface FinanceSnapshot {
  contractFrom: string; commissionPct: number; processingFeePct: number; processingFeeParty: ContractTerms["processingFeeParty"];
  discountFunding: ContractTerms["defaultDiscountFunding"]; restaurantProcessingNgwee: number; platformProcessingNgwee: number;
}

/**
 * The restaurant's contract replaces the platform's processing-fee rule: the customer pays it, the restaurant pays it
 * out of its proceeds, or the platform absorbs it. Commission comes off the restaurant's proceeds at release.
 */
export function applyContract(q: Quote, c: ContractTerms): { quote: Quote; finance: FinanceSnapshot } {
  const base = q.goodsNgwee + q.deliveryNgwee + q.serviceFeeNgwee + q.insurancePremiumNgwee;
  const fee = Math.round((base * c.processingFeePct) / 100);
  const customer = c.processingFeeParty === "customer" ? fee : 0;
  return {
    quote: { ...q, processingFeeNgwee: customer, totalNgwee: base + customer },
    finance: { contractFrom: c.effectiveFrom, commissionPct: c.commissionPct, processingFeePct: c.processingFeePct, processingFeeParty: c.processingFeeParty,
      discountFunding: c.defaultDiscountFunding, restaurantProcessingNgwee: c.processingFeeParty === "restaurant" ? fee : 0,
      platformProcessingNgwee: c.processingFeeParty === "platform" ? fee : 0 },
  };
}

/** What the platform keeps from a restaurant order's food value: commission plus a restaurant-borne processing fee. */
export function restaurantDeduction(goodsNgwee: number, f: { commissionPct: number; restaurantProcessingNgwee: number }) {
  const commission = Math.round((goodsNgwee * f.commissionPct) / 100);
  const total = Math.min(goodsNgwee, commission + Math.max(0, f.restaurantProcessingNgwee));
  return { commissionNgwee: Math.min(goodsNgwee, commission), processingNgwee: total - Math.min(goodsNgwee, commission), totalNgwee: total };
}

/* ---------------------------------------------------------------- per-order statement */

export interface LedgerRow { type: "HELD" | "RELEASED" | "REFUNDED"; leg: string; party?: string; amountNgwee: number }
export interface PayoutRow { ref: string; leg: string; amountNgwee: number; status: string }
import { moneyText } from "../money";

export interface OrderRow {
  /** The order's currency (ZMW unless the restaurant is in another country). */
  currency?: string;
  id: string; state: string; kitchenStatus?: string | null; branchId?: string | null; branchName?: string | null; createdMs: number;
  items: { title: string; qty: number; unitNgwee: number; lineNgwee: number; modsNgwee?: number; mods?: string[] }[];
  goodsNgwee: number; savingsNgwee: number; deliveryNgwee: number; serviceFeeNgwee: number; processingFeeNgwee: number; totalNgwee: number;
  paymentStatus?: string; paidRef?: string | null; fulfilment?: string; finance?: FinanceSnapshot | null;
  flatPlatformFeeNgwee?: number;
}

const FINAL_OK = new Set(["DELIVERED", "COMPLETED", "PAYOUT_PENDING_RETRY"]);
const CANCELLED = new Set(["REFUNDED", "CANCELLED"]);
const sum = (rows: LedgerRow[], f: (r: LedgerRow) => boolean) => rows.filter(f).reduce((a, r) => a + r.amountNgwee, 0);

export function statement(o: OrderRow, ledger: LedgerRow[], payouts: PayoutRow[]) {
  const held = sum(ledger, (r) => r.type === "HELD");
  const refunded = sum(ledger, (r) => r.type === "REFUNDED");
  const sellerReleased = sum(ledger, (r) => r.type === "RELEASED" && r.leg === "seller_proceeds");
  const completed = FINAL_OK.has(o.state);
  const cancelled = CANCELLED.has(o.state) || ["rejected", "cancelled"].includes(o.kitchenStatus ?? "");
  const ded = o.finance ? restaurantDeduction(o.goodsNgwee, o.finance) : { commissionNgwee: Math.min(o.flatPlatformFeeNgwee ?? 0, o.goodsNgwee), processingNgwee: 0, totalNgwee: Math.min(o.flatPlatformFeeNgwee ?? 0, o.goodsNgwee) };
  const expectedPayable = cancelled ? 0 : o.goodsNgwee - ded.totalNgwee;
  const sellerPayouts = payouts.filter((p) => p.leg === "seller");
  const settled = sellerPayouts.filter((p) => p.status === "DISBURSED" || p.status === "CREDITED").reduce((a, p) => a + p.amountNgwee, 0);
  return {
    orderId: o.id, createdMs: o.createdMs, branchId: o.branchId ?? null, branchName: o.branchName ?? null, state: o.state, kitchenStatus: o.kitchenStatus ?? null,
    fulfilment: o.fulfilment ?? "delivery", paidRef: o.paidRef ?? null,
    productsNgwee: o.items.reduce((a, i) => a + (i.lineNgwee - (i.modsNgwee ?? 0) * i.qty), 0),
    modifiersNgwee: o.items.reduce((a, i) => a + (i.modsNgwee ?? 0) * i.qty, 0),
    grossNgwee: o.goodsNgwee + o.savingsNgwee, discountNgwee: o.savingsNgwee, discountFunding: o.finance?.discountFunding ?? "restaurant",
    foodNgwee: o.goodsNgwee, deliveryNgwee: o.deliveryNgwee, serviceFeeNgwee: o.serviceFeeNgwee, customerProcessingNgwee: o.processingFeeNgwee,
    paymentNgwee: held > 0 ? o.totalNgwee : 0, paid: held > 0 || o.paymentStatus === "PAID",
    commissionPct: o.finance?.commissionPct ?? null, commissionNgwee: cancelled ? 0 : ded.commissionNgwee, restaurantProcessingNgwee: cancelled ? 0 : ded.processingNgwee,
    refundNgwee: refunded, payableNgwee: expectedPayable, releasedNgwee: sellerReleased, settledNgwee: settled,
    settlementRef: sellerPayouts[0]?.ref ?? null, settlementStatus: sellerPayouts[0]?.status ?? (sellerReleased > 0 ? "RELEASED" : completed ? "PENDING" : null),
    completed, cancelled,
  };
}
export type Statement = ReturnType<typeof statement>;

/* ---------------------------------------------------------------- reconciliation */

export type ExceptionType = "completed_not_paid" | "paid_not_completed" | "refund_missing" | "orphan_refund" | "settlement_mismatch" | "duplicate_reference" | "unsettled" | "payout_failed";
export const EXCEPTION_LABEL: Record<ExceptionType, string> = {
  completed_not_paid: "Completed order without confirmed payment", paid_not_completed: "Paid order not completed or refunded",
  refund_missing: "Cancelled after payment but no refund recorded", orphan_refund: "Refund without an original payment",
  settlement_mismatch: "Amount released or paid differs from the expected payable", duplicate_reference: "Payment reference used on more than one order",
  unsettled: "Released to the restaurant but not paid out yet", payout_failed: "Payout to the restaurant failed",
};

/**
 * Compares orders, payments, refunds, releases and payouts and returns one exception per disagreement.
 * [now] and the waiting limits are parameters so the rules are testable.
 */
export function findExceptions(rows: { order: OrderRow; ledger: LedgerRow[]; payouts: PayoutRow[] }[], now: number, o = { stuckHours: 24, unsettledHours: 48 }) {
  const out: { orderId: string; type: ExceptionType; detail: string; amountNgwee: number }[] = [];
  const refs = new Map<string, string[]>();
  for (const r of rows) if (r.order.paidRef) refs.set(r.order.paidRef, [...(refs.get(r.order.paidRef) ?? []), r.order.id]);
  for (const { order, ledger, payouts } of rows) {
    const s = statement(order, ledger, payouts);
    const K = (n: number) => moneyText(n, order.currency ?? "ZMW");
    const held = sum(ledger, (x) => x.type === "HELD");
    const age = now - order.createdMs;
    if (s.completed && held === 0) out.push({ orderId: order.id, type: "completed_not_paid", detail: `State ${order.state} but no payment held in escrow.`, amountNgwee: order.totalNgwee });
    if (held > 0 && s.cancelled && s.refundNgwee === 0) out.push({ orderId: order.id, type: "refund_missing", detail: `Paid ${K(held)}, order ${order.kitchenStatus ?? order.state.toLowerCase()}, no refund.`, amountNgwee: held });
    if (held > 0 && !s.completed && !s.cancelled && age > o.stuckHours * 3_600_000) out.push({ orderId: order.id, type: "paid_not_completed", detail: `Paid ${Math.round(age / 3_600_000)} h ago, still ${order.kitchenStatus ?? order.state.toLowerCase()}.`, amountNgwee: held });
    if (s.refundNgwee > 0 && held === 0) out.push({ orderId: order.id, type: "orphan_refund", detail: "A refund is recorded but no payment was held.", amountNgwee: s.refundNgwee });
    if (s.releasedNgwee > 0 && s.releasedNgwee !== s.payableNgwee) out.push({ orderId: order.id, type: "settlement_mismatch", detail: `Released ${K(s.releasedNgwee)}, expected ${K(s.payableNgwee)}.`, amountNgwee: s.releasedNgwee - s.payableNgwee });
    if (s.settledNgwee > 0 && s.settledNgwee !== s.releasedNgwee) out.push({ orderId: order.id, type: "settlement_mismatch", detail: `Paid out ${K(s.settledNgwee)}, released ${K(s.releasedNgwee)}.`, amountNgwee: s.settledNgwee - s.releasedNgwee });
    const failed = payouts.find((p) => p.leg === "seller" && ["ESCALATED", "FAILED_RETRY"].includes(p.status));
    if (failed) out.push({ orderId: order.id, type: "payout_failed", detail: `Payout ${failed.ref} is ${failed.status.toLowerCase().replace("_", " ")}.`, amountNgwee: failed.amountNgwee });
    else if (s.releasedNgwee > 0 && s.settledNgwee === 0 && age > o.unsettledHours * 3_600_000) out.push({ orderId: order.id, type: "unsettled", detail: `${K(s.releasedNgwee)} released, not paid out after ${Math.round(age / 3_600_000)} h.`, amountNgwee: s.releasedNgwee });
    const same = order.paidRef ? refs.get(order.paidRef) ?? [] : [];
    if (same.length > 1) out.push({ orderId: order.id, type: "duplicate_reference", detail: `Reference ${order.paidRef} is also on ${same.filter((x) => x !== order.id).join(", ")}.`, amountNgwee: order.totalNgwee });
  }
  return out;
}

/** Period totals for the reconciliation centre, from the same statements shown order by order. */
export function summarise(st: Statement[]) {
  const t = (f: (s: Statement) => number, keep: (s: Statement) => boolean = () => true) => st.filter(keep).reduce((a, s) => a + f(s), 0);
  const done = (s: Statement) => s.completed;
  return {
    ordersReceived: st.filter((s) => s.paid).length, ordersAccepted: st.filter((s) => s.paid && !["awaiting_payment", "awaiting_acceptance", "rejected"].includes(s.kitchenStatus ?? "")).length,
    ordersCompleted: st.filter(done).length, ordersCancelled: st.filter((s) => s.cancelled).length,
    grossCompletedNgwee: t((s) => s.grossNgwee, done), restaurantDiscountsNgwee: t((s) => (s.discountFunding === "restaurant" ? s.discountNgwee : 0), done),
    platformDiscountsNgwee: t((s) => (s.discountFunding === "platform" ? s.discountNgwee : 0), done),
    foodCompletedNgwee: t((s) => s.foodNgwee, done), refundsNgwee: t((s) => s.refundNgwee), deliveryChargesNgwee: t((s) => s.deliveryNgwee, done),
    commissionNgwee: t((s) => s.commissionNgwee, done), processingFeesNgwee: t((s) => s.restaurantProcessingNgwee, done),
    payableNgwee: t((s) => s.payableNgwee, done), settledNgwee: t((s) => s.settledNgwee), outstandingNgwee: t((s) => Math.max(0, s.payableNgwee - s.settledNgwee), done),
  };
}

/** CSV with a header row; values are quoted when needed. Money in kwacha with two decimals. */
export function toCsv(st: Statement[]) {
  const K = (n: number) => (n / 100).toFixed(2);
  const head = ["Order", "Date", "Branch", "Fulfilment", "Status", "Gross (K)", "Discounts (K)", "Discount funded by", "Food (K)", "Delivery (K)", "Commission %", "Commission (K)",
    "Restaurant processing (K)", "Refund (K)", "Payable (K)", "Settled (K)", "Settlement ref", "Payment ref"];
  const q = (v: unknown) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const rows = st.map((s) => [s.orderId, new Date(s.createdMs + 2 * 3_600_000).toISOString().slice(0, 16).replace("T", " "), s.branchName ?? "", s.fulfilment,
    s.cancelled ? "cancelled" : s.completed ? "completed" : (s.kitchenStatus ?? s.state).toLowerCase(), K(s.grossNgwee), K(s.discountNgwee), s.discountFunding, K(s.foodNgwee),
    K(s.deliveryNgwee), s.commissionPct ?? "", K(s.commissionNgwee), K(s.restaurantProcessingNgwee), K(s.refundNgwee), K(s.payableNgwee), K(s.settledNgwee), s.settlementRef ?? "", s.paidRef ?? ""]);
  return [head, ...rows].map((r) => r.map(q).join(",")).join("\n");
}
