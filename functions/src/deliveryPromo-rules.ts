/**
 * Fixed delivery-fee promotion codes (pure rules, unit-tested). Example: SELOTEST1 — the buyer pays K1.00 for delivery
 * whatever the distance, and the rider is credited exactly K1.00 when the delivery is confirmed.
 *
 * Money rule: the buyer's delivery payment funds the rider's earning one-for-one. The order's fee snapshot carries
 * 0 % rider platform fee, 0 % Social Fund and 0 % hero bonus, so every place that computes the rider's share from the
 * snapshot (pending at accept, release at delivery, reversal on refund) gets exactly the delivery amount. Seller
 * proceeds and the seller's platform fee are untouched; the platform adds nothing.
 */

export type DeliveryPromoType = "fixed_delivery";

export interface DeliveryPromo {
  code: string;
  name: string;
  type: DeliveryPromoType;
  /** What the buyer pays for delivery (minor units). */
  customerDeliveryNgwee: number;
  /** What the rider is credited on confirmed delivery: always equal to the buyer's delivery payment. */
  riderCreditNgwee: number;
  currency: string;
  countryCode: string;
  active: boolean;
  /** Always null: these promotions never expire; only a Super Admin switches them off. */
  expiresAt: null;
  /** Optional caps, independent of time. null = no cap. */
  maxRedemptions: number | null;
  maxPerBuyer: number | null;
  redemptions: number;
}

export const PROMO_SUCCESS = (amount: string) => `Promotion successfully applied. Your delivery fee is ${amount}.`;

export function normalisePromoCode(v: unknown): string | null {
  const c = String(v ?? "").trim().toUpperCase().replace(/\s+/g, "");
  return /^[A-Z0-9]{4,20}$/.test(c) ? c : null;
}

/** The preset the Super Admin creates with one tap (PRD: Permanent K1 Delivery Test Promotion). */
export const SELOTEST1: Omit<DeliveryPromo, "redemptions"> = {
  code: "SELOTEST1", name: "Permanent K1 Delivery Test Promotion", type: "fixed_delivery",
  customerDeliveryNgwee: 100, riderCreditNgwee: 100, currency: "ZMW", countryCode: "ZM",
  active: true, expiresAt: null, maxRedemptions: null, maxPerBuyer: null,
};

const cap = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n < 1 || n > 10_000_000) throw new Error("A redemption limit must be a whole number of at least 1, or empty for no limit.");
  return n;
};

/** Cleans what the back office sends. The rider credit is always set equal to the buyer's delivery fee. */
export function cleanPromo(raw: Record<string, any>, existing?: Partial<DeliveryPromo>): Omit<DeliveryPromo, "redemptions"> {
  const code = normalisePromoCode(raw.code ?? existing?.code);
  if (!code) throw new Error("Use 4–20 letters or digits for the code.");
  const name = String(raw.name ?? existing?.name ?? "").trim().slice(0, 80);
  if (name.length < 3) throw new Error("Give the promotion a name.");
  const fee = Math.round(Number(raw.customerDeliveryNgwee ?? existing?.customerDeliveryNgwee));
  if (!Number.isFinite(fee) || fee < 1 || fee > 100_000) throw new Error("Set the delivery fee the customer pays (at least 0.01).");
  if ("expiresAt" in raw && raw.expiresAt != null) throw new Error("Delivery promotions don't expire. Switch it off when it should stop.");
  return { code, name, type: "fixed_delivery", customerDeliveryNgwee: fee, riderCreditNgwee: fee,
    currency: String(raw.currency ?? existing?.currency ?? "ZMW").toUpperCase(), countryCode: String(raw.countryCode ?? existing?.countryCode ?? "ZM").toUpperCase(),
    active: raw.active === undefined ? existing?.active ?? true : raw.active === true, expiresAt: null,
    maxRedemptions: "maxRedemptions" in raw ? cap(raw.maxRedemptions) : existing?.maxRedemptions ?? null,
    maxPerBuyer: "maxPerBuyer" in raw ? cap(raw.maxPerBuyer) : existing?.maxPerBuyer ?? null };
}

/** Why this code can't be used on this order (shown to the buyer), or null. */
export function promoProblem(p: Partial<DeliveryPromo> | undefined, o: { currency: string; countryCode: string; collection: boolean; buyerUses: number }): string | null {
  if (!p || p.type !== "fixed_delivery") return "That promotion code isn't valid.";
  if (!p.active) return "That promotion code is no longer active.";
  if (o.collection) return "This promotion is for delivery orders.";
  if (p.currency !== o.currency || p.countryCode !== o.countryCode) return "That promotion code isn't available in this country.";
  if (p.maxRedemptions != null && (p.redemptions ?? 0) >= p.maxRedemptions) return "That promotion code has been fully used.";
  if (p.maxPerBuyer != null && o.buyerUses >= p.maxPerBuyer) return "You've already used this promotion code the maximum number of times.";
  return null;
}

/**
 * The checkout quote with the delivery fee replaced. The payment processing fee is worked out again on the new total
 * (it is a percentage of what the buyer pays); nothing else changes.
 */
export function applyFixedDelivery<Q extends { goodsNgwee: number; deliveryNgwee: number; serviceFeeNgwee: number; insurancePremiumNgwee?: number; processingFeeNgwee: number; totalNgwee: number }>(
  q: Q, fixedNgwee: number, processingPct: number): Q & { normalDeliveryNgwee: number } {
  const premium = q.insurancePremiumNgwee ?? 0;
  const processing = q.processingFeeNgwee > 0 ? Math.round(((q.goodsNgwee + fixedNgwee + q.serviceFeeNgwee + premium) * (processingPct ?? 0)) / 100) : 0;
  const totalNgwee = q.totalNgwee - q.deliveryNgwee - q.processingFeeNgwee + fixedNgwee + processing;
  return { ...q, normalDeliveryNgwee: q.deliveryNgwee, deliveryNgwee: fixedNgwee, processingFeeNgwee: processing, totalNgwee };
}

/** The order's fee snapshot under the promotion: the rider keeps the whole delivery payment, no platform top-up. */
export function promoFeeSnapshot<S extends Record<string, unknown>>(snap: S): S & { riderPlatformFeePct: 0; socialFundPct: 0; heroBonusPct: 0 } {
  return { ...snap, riderPlatformFeePct: 0, socialFundPct: 0, heroBonusPct: 0 };
}

/** Reconciliation for one promo order: what the buyer paid for delivery against what the rider was credited. */
export function reconcile(deliveryPaidNgwee: number, riderCreditedNgwee: number, delivered: boolean) {
  const differenceNgwee = deliveryPaidNgwee - riderCreditedNgwee;
  return { deliveryPaidNgwee, riderCreditedNgwee, differenceNgwee, status: !delivered ? "OPEN" : differenceNgwee === 0 ? "BALANCED" : "MISMATCH" } as const;
}
