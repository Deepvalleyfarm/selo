/**
 * Paying a large marketplace order in several mobile money payments (docs/PART_PAYMENTS.md). Pure rules, unit-tested.
 *
 * The same rules as the car instalments (auto/core.ts): the server works out every amount, one payment is awaited at a
 * time, everything received stays in escrow until the total is reached, and nothing is dispatched, handed over or
 * released before that. Amounts are integer minor units.
 */
import { nextPayment, planPayments } from "../auto/core";
import { shopKind, type ShopKind } from "../shopRules";

/** K10,000: the most one mobile money payment may be, unless the back office sets another limit. */
export const DEFAULT_MAX_PAYMENT_MINOR = 1_000_000;
/** The smallest payment a buyer may choose, and the smallest balance a payment may leave behind (K100, as for cars). */
export const MIN_PART_MINOR = 10_000;

export const PROVIDERS = ["airtel", "mtn", "zamtel"] as const;
type LimitConfig = { maxPaymentKwacha?: unknown; maxPaymentAirtelKwacha?: unknown; maxPaymentMtnKwacha?: unknown; maxPaymentZamtelKwacha?: unknown };
type CountryLimit = { maxPaymentMinor?: unknown; maxPaymentByProvider?: Record<string, unknown> } | null | undefined;

const pos = (v: unknown) => (Number(v) > 0 && Number.isFinite(Number(v)) ? Math.floor(Number(v)) : null);

/**
 * The most one payment may be for a country and network. Zambia: Fees & config (platformConfig), K10,000 by default.
 * Other countries: Country settings (countryCommerce/{cc}); null = no limit set there, so orders keep one payment.
 * A network's own limit can only lower the country's, never raise it.
 */
export function paymentLimit(countryCode: string, provider: string | null | undefined, cfg: LimitConfig, country?: CountryLimit): number | null {
  const p = String(provider ?? "").toLowerCase();
  if (countryCode === "ZM") {
    const base = pos(Number(cfg.maxPaymentKwacha ?? 0) * 100) ?? DEFAULT_MAX_PAYMENT_MINOR;
    const own = { airtel: cfg.maxPaymentAirtelKwacha, mtn: cfg.maxPaymentMtnKwacha, zamtel: cfg.maxPaymentZamtelKwacha }[p as (typeof PROVIDERS)[number]];
    return Math.min(base, pos(Number(own ?? 0) * 100) ?? base);
  }
  const base = pos(country?.maxPaymentMinor), own = pos(country?.maxPaymentByProvider?.[p]);
  return base === null ? own : own === null ? base : Math.min(base, own);
}

/** What the checkout shows: how many payments at the limit, and the first one. */
export function planPreview(totalMinor: number, limitMinor: number | null) {
  const parts = totalMinor <= 0 ? [] : limitMinor === null ? [totalMinor] : planPayments(totalMinor, limitMinor, MIN_PART_MINOR);
  return { limitMinor, multiple: parts.length > 1, payments: parts.length, firstMinor: parts[0] ?? 0, parts: parts.slice(0, 40), minMinor: MIN_PART_MINOR };
}
export const nextPart = (totalMinor: number, receivedMinor: number, limitMinor: number | null, askedMinor?: number | null) =>
  nextPayment(totalMinor, receivedMinor, limitMinor ?? Number.MAX_SAFE_INTEGER, askedMinor, MIN_PART_MINOR);

/* ------------------------------------------------------------------ cars and property bought through the marketplace */

type Line = { id: string; title?: string; description?: string; category?: string; subcategory?: string; priceNgwee?: number };
export type HandoverKind = Exclude<ShopKind, "shop">;

/**
 * A whole car or a property is handed over in person: no delivery fee, no rider and no delivery address, whichever
 * route the buyer used. It is bought on its own (one listing, quantity 1). Car parts are ordinary goods.
 */
export function handoverOf(lines: Line[], qtys: number[]): { kind: HandoverKind | null; problem: string | null } {
  const kinds = lines.map((l) => shopKind(l));
  const i = kinds.findIndex((k) => k !== "shop");
  if (i < 0) return { kind: null, problem: null };
  const kind = kinds[i] as HandoverKind;
  const what = kind === "car" ? "A car" : "A property";
  if (lines.length > 1) return { kind, problem: `${what} is bought on its own because it is handed over in person, without delivery. Remove "${lines[i].title ?? "it"}" from this cart and buy it separately, or remove the other items.` };
  if (Math.max(1, Math.floor(Number(qtys[i]) || 1)) !== 1) return { kind, problem: `${what} can only be bought one at a time.` };
  return { kind, problem: null };
}
export const HANDOVER_PLACE: Record<HandoverKind, string> = { car: "Handover in person with the seller", property: "Handover in person with the seller" };

/* ------------------------------------------------------------------ escrow legs */

export type HeldLeg = "goods" | "delivery_fee" | "service_fee" | "processing_fee" | "sms_fee";
type Money = { goodsNgwee?: number; deliveryNgwee?: number; serviceFeeNgwee?: number; processingFeeNgwee?: number; pickupSmsFeeNgwee?: number; smsCouponDiscountNgwee?: number };
export const smsNet = (o: Money) => Math.max(0, (o.pickupSmsFeeNgwee ?? 0) - (o.smsCouponDiscountNgwee ?? 0));
export const orderLegs = (o: Money): [HeldLeg, number][] => [["goods", o.goodsNgwee ?? 0], ["delivery_fee", o.deliveryNgwee ?? 0], ["service_fee", o.serviceFeeNgwee ?? 0],
  ["processing_fee", o.processingFeeNgwee ?? 0], ["sms_fee", smsNet(o)]];

/** Which part of the order a payment covers: goods first, then delivery and fees. All payments together = the same legs one payment would hold. */
export function legsFor(o: Money, alreadyHeld: number, amount: number): [HeldLeg, number][] {
  const out: [HeldLeg, number][] = [];
  let skip = alreadyHeld, left = amount;
  for (const [leg, total] of orderLegs(o)) {
    const free = Math.max(0, total - skip); skip = Math.max(0, skip - total);
    const a = Math.min(free, left);
    if (a > 0) { out.push([leg, a]); left -= a; }
  }
  if (left > 0) throw new Error(`payment of ${amount} is more than the order's balance`);
  return out;
}

/** Split a refund over the wallets the money came from, most recent payment first. */
export function refundByWallet(amount: number, pays: { seq: number; msisdn: string; appliedMinor: number }[]): [string, number][] {
  const by = new Map<string, number>();
  let left = amount;
  for (const p of [...pays].sort((a, b) => b.seq - a.seq)) {
    if (left <= 0) break;
    const a = Math.min(left, p.appliedMinor);
    if (a > 0) by.set(p.msisdn, (by.get(p.msisdn) ?? 0) + a);
    left -= a;
  }
  if (left > 0) throw new Error(`refund of ${amount} is more than was received`);
  return [...by.entries()];
}

export const UPDATE_NEEDED = (total: string, limit: string) =>
  `This order is ${total}. Mobile money allows up to ${limit} per payment, so it is paid in several payments. Update the SeloNaChipa app to pay in parts. Nothing has been charged.`;

/** When the money leaves escrow, for shared links: at rider pickup normally; by the buyer's code for large orders, cars and property. */
export function escrowPromise(l: { title?: string; description?: string; category?: string; priceNgwee?: number }): string {
  if (shopKind(l) !== "shop") return "your money is held until you meet the seller and give them your release code. No delivery fee";
  return Number(l.priceNgwee ?? 0) > DEFAULT_MAX_PAYMENT_MINOR ? "pay in parts by mobile money; everything is held until your order is delivered and you give your code" : "your money is held until a rider collects your order";
}
