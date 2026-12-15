/**
 * Append-only escrow ledger (§9.4). Every movement of buyer/sender money is a separate entry:
 * HELD on payment, RELEASED per leg on a verified delivery code (or admin override), REFUNDED on cancellation.
 * Clients can never write here (security rules); entries are never updated or deleted.
 */
import { FieldValue, type Transaction } from "firebase-admin/firestore";
import { db } from "./config";
import { reserveInTx } from "./agency/engine";
import { buyerRef } from "./agency/rules";

export type OrderKind = "parcel" | "order";
export type LedgerType = "HELD" | "RELEASED" | "REFUNDED";
export type Leg = "delivery_fee" | "sending_fee" | "insurance" | "goods" | "service_fee" | "processing_fee"
  | "rider_earnings" | "platform_fee" | "social_fund" | "seller_proceeds" | "hero_bonus" | "refund" | "sms_fee"
  // Courier Enterprise: the courier company's own margin on a shipment its customer paid through SeloNaChipa (courier money, never platform revenue)
  | "courier_margin"
  // Inter-town (Logistics Phase 6): the hub-to-hub transport charge, split into the operator's payout and SeloNaChipa's margin
  | "linehaul_fee" | "operator_payout"
  // Growth Network: reward credits used at checkout, funded by the platform (settles the rewards liability)
  | "growth_credit"
  // Passenger trips: the fare held in escrow, then released as platform_fee / rider_earnings / social_fund
  | "trip_fare"
  // Automotive: installments held for a vehicle sale, then released as seller proceeds / commission / platform fee / third-party services
  | "vehicle_payment" | "commission" | "third_party_service" | "excess_refund"
  // Real Estate: purchase payments, a tenant's refundable security deposit (kept apart from rent) and rent
  | "property_payment" | "security_deposit" | "rent";

export interface LedgerEntry {
  kind: OrderKind | "trip" | "carpool" | "vehicle" | "property"; orderId: string; type: LedgerType; leg: Leg; amountNgwee: number;
  party: "escrow" | "rider" | "platform" | "rider_social_fund" | "seller" | "payer" | "courier" | "operator" | "provider";
  partyUid?: string | null; balanceBefore?: number | null; balanceAfter?: number | null;
  override?: boolean; by?: string; ref?: string | null; note?: string | null;
}

export function writeLedger(tx: Transaction | FirebaseFirestore.WriteBatch, e: LedgerEntry) {
  if (!Number.isFinite(e.amountNgwee) || e.amountNgwee < 0) throw new Error(`bad ledger amount ${e.amountNgwee}`);
  const ref = db.collection("escrow_ledger").doc();
  (tx as Transaction).set(ref, { override: false, partyUid: null, balanceBefore: null, balanceAfter: null, by: "system", ref: null, note: null,
    ...e, at: FieldValue.serverTimestamp() });
  return ref.id;
}

/** Guard document that makes each escrow release happen exactly once (§9.4 idempotency). */
export const releaseGuard = (kind: OrderKind, id: string) => db.doc(`escrow_releases/${kind}_${id}`);
export const coll = (kind: OrderKind) => (kind === "parcel" ? "parcels" : "orders");
export const statusField = (kind: OrderKind) => (kind === "parcel" ? "status" : "state");

/**
 * Seller proceeds leave escrow into the seller's Selo Ledger (sellerStats.earningsNgwee, the balance the app shows and
 * the seller withdraws from), never straight to mobile money. Writes the RELEASED escrow entry, the seller's ledger
 * line and the balance in the caller's transaction; the order's sellerPayoutStatus becomes CREDITED.
 */
export function creditSellerInTx(tx: Transaction, orderId: string, o: FirebaseFirestore.DocumentData, amountNgwee: number,
  meta: { note: string; by?: string; platformFeeNgwee?: number; countOrder?: boolean; commissionDeferredNgwee?: number }) {
  // Buyer → seller: the purchase is always credited to the actual seller, never to the agent who listed it.
  if (o.agentUid && o.agentUid === o.sellerUid) throw new Error(`order ${orderId}: agent and seller are the same account`);
  if (amountNgwee > 0) writeLedger(tx, { kind: "order", orderId, type: "RELEASED", leg: "seller_proceeds", party: "seller", partyUid: o.sellerUid,
    amountNgwee, note: `${meta.note} · to Selo Ledger`, by: meta.by ?? "system" });
  const inc = FieldValue.increment(amountNgwee);
  // Agency sale: the agent's commission is set aside from these proceeds as a separate, visible obligation (agency/engine.ts).
  const reserved = o.agency ? reserveInTx(tx, orderId, o, amountNgwee) : 0;
  tx.set(db.doc(`sellerStats/${o.sellerUid}`), { earningsNgwee: FieldValue.increment(amountNgwee - reserved), todayNgwee: inc, monthNgwee: inc,
    ...(meta.countOrder !== false ? { monthOrders: FieldValue.increment(1) } : {}), lastCreditAt: FieldValue.serverTimestamp() }, { merge: true });
  tx.set(db.collection(`ledgers/${o.sellerUid}/entries`).doc(`sale_${orderId}`), { type: "sale_credit", kind: "order", orderId, gross: o.goodsNgwee ?? 0,
    platformFee: meta.platformFeeNgwee ?? 0, net: amountNgwee, balanceDelta: amountNgwee - reserved,
    // Seller commission collected on withdrawal instead (payouts/withdrawalFees.ts): credited in full; shown on the statement.
    commissionDeferredMinor: meta.commissionDeferredNgwee ?? 0, item: (o.items ?? []).map((i: { title: string; qty: number }) => `${i.qty} × ${i.title}`).join(", "),
    // Seller ledger purchase record: buyer, listings, agent attribution (metadata only), delivery, payment and settlement.
    buyerRef: o.buyerUid ? buyerRef(o.buyerUid) : null, listingIds: (o.items ?? []).map((i: { listingId?: string }) => i.listingId).filter((x: unknown): x is string => typeof x === "string"),
    agentUid: o.agency?.agentUid ?? o.agentUid ?? null, agencyAgreementId: o.agency?.agreementId ?? null, commissionSetAsideNgwee: reserved,
    deliveryNgwee: o.deliveryNgwee ?? 0, taxesNgwee: o.taxNgwee ?? 0, escrowStatus: "RELEASED", paymentMethod: "mobile_money", currency: o.currency ?? "ZMW",
    status: "CREDITED", settlementRef: `sale_${orderId}`,
    note: meta.note, at: FieldValue.serverTimestamp() });
  tx.update(db.doc(`orders/${orderId}`), { sellerPayoutStatus: "CREDITED", sellerCreditedAt: FieldValue.serverTimestamp(), sellerCreditNgwee: amountNgwee });
}
