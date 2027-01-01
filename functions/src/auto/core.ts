/**
 * Automotive Marketplace & Car Dealer module — pure rules (no I/O), unit-tested.
 *
 * Amounts are integer minor units of the listing's currency (ngwee for ZMW). Nothing here talks to Firestore,
 * payment providers or AI; the callables in ./index.ts and ./admin.ts use these rules so the same numbers appear
 * in the app, the back office, the ledger and the tests.
 */
import { MAX_COMMISSION_PCT } from "../hire/model";

/* ------------------------------------------------------------------ vocabularies */

export const BODY_TYPES = ["SUV", "Sedan", "Hatchback", "Pickup", "Station wagon", "Van", "Minibus", "Bus", "Truck", "Coupe", "Convertible", "Other"] as const;
export const FUELS = ["Petrol", "Diesel", "Hybrid", "Electric", "Gas"] as const;
export const TRANSMISSIONS = ["Automatic", "Manual"] as const;
export const DRIVETRAINS = ["2WD", "4WD", "AWD"] as const;
export const STEERING = ["Right-hand", "Left-hand"] as const;
export const CONDITIONS = ["Brand new", "Used", "Refurbished"] as const;
export const REG_STATUSES = ["Registered", "Unregistered", "Imported (not yet registered)"] as const;
export const CUSTOMS = ["Cleared", "In progress", "Not cleared", "Not applicable"] as const;
export const FITNESS = ["Valid", "Expired", "Not done"] as const;
export const INSURANCE = ["Insured", "Not insured"] as const;
export const PHOTO_SLOTS = ["side", "front", "rear", "interior", "detail"] as const;
export const PHOTO_LABEL: Record<string, string> = { side: "Side exterior", front: "Front exterior", rear: "Rear exterior", interior: "Interior / dashboard", detail: "Engine or detail" };
export const MAX_PHOTOS = 5;
export const MAKES = ["Toyota", "Nissan", "Honda", "Mazda", "Mitsubishi", "Subaru", "Suzuki", "Isuzu", "Hyundai", "Kia", "Ford", "Volkswagen", "Mercedes-Benz", "BMW",
  "Audi", "Land Rover", "Lexus", "Jeep", "Peugeot", "Renault", "Volvo", "Chevrolet", "Tata", "Mahindra", "Hino", "Fuso", "Scania", "MAN", "Other"] as const;

/** Where a fact came from, shown next to it: buyers can tell checked facts from the seller's word and from gaps. */
export type Source = "DOCUMENT" | "SELLER" | "INSPECTED" | "NOT_PROVIDED";
export const SOURCE_LABEL: Record<Source, string> = { DOCUMENT: "Document attached", SELLER: "Seller-declared", INSPECTED: "Independent inspection", NOT_PROVIDED: "Not provided" };

export const DEALER_KINDS = ["DEALERSHIP", "PRIVATE"] as const;
export type DealerKind = (typeof DEALER_KINDS)[number];
export const DEALER_STATUSES = ["UNVERIFIED", "PENDING", "VERIFIED", "REJECTED", "SUSPENDED"] as const;
export type DealerStatus = (typeof DEALER_STATUSES)[number];

export const VEHICLE_STATUSES = ["DRAFT", "AVAILABLE", "PAUSED", "RESERVED", "PAID", "AWAITING_DELIVERY", "SOLD", "SUSPENDED", "ARCHIVED"] as const;
export type VehicleStatus = (typeof VEHICLE_STATUSES)[number];
/** Statuses a buyer can see in search (sold cars stay viewable by link but leave search). */
export const LISTED: VehicleStatus[] = ["AVAILABLE", "RESERVED"];

export const ORDER_STATUSES = ["RESERVED", "PART_PAID", "PAYMENT_OVERDUE", "FUNDED", "HANDOVER_STARTED", "ACCEPTED", "COMPLETED", "DISPUTED", "REFUNDED", "PARTLY_REFUNDED", "CANCELLED", "EXPIRED"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const SERVICE_KINDS = ["ownership", "fitness", "insurance", "road_tax", "registration", "customs", "inspection", "delivery", "other"] as const;
export type ServiceKind = (typeof SERVICE_KINDS)[number];
export const SERVICE_LABEL: Record<ServiceKind, string> = { ownership: "Change of ownership", fitness: "Road fitness", insurance: "Vehicle insurance", road_tax: "Road tax",
  registration: "Registration assistance", customs: "Customs clearance", inspection: "Independent inspection", delivery: "Delivery to your address", other: "Other service" };

export const DISPUTE_REASONS = ["not_delivered", "wrong_vehicle", "different_from_advert", "undisclosed_damage", "wrong_mileage_or_specs", "missing_accessories",
  "ownership_documents", "mechanical_fault"] as const;
export type DisputeReason = (typeof DISPUTE_REASONS)[number];
export const DISPUTE_LABEL: Record<DisputeReason, string> = { not_delivered: "Car not delivered", wrong_vehicle: "Wrong vehicle delivered", different_from_advert: "Different from the advert",
  undisclosed_damage: "Undisclosed accident damage", wrong_mileage_or_specs: "Wrong mileage or specifications", missing_accessories: "Missing agreed accessories",
  ownership_documents: "Ownership or registration problem", mechanical_fault: "Mechanical fault found at handover" };

/* ------------------------------------------------------------------ configuration */

export type CountryAuto = {
  enabled: boolean;               // listings and discovery in this country (new countries start off)
  paymentsEnabled: boolean;       // purchases through escrow (off until provider limits are confirmed)
  maxTxnMinor: number;            // platform cap per mobile money transaction (never above the provider's own limit)
  maxTxnByProvider: Record<string, number>; // e.g. { airtel: 1_000_000, mtn: 1_000_000 }
  commissionPct: number;          // of the agreed vehicle price
  platformFeeMinor: number;       // per completed sale
  /** Per service kind, on services a dealer provides with a sale. Applies until a services rate is set under Automotive commission. */
  serviceCommissionPct?: Record<string, number>;
  reservationHours: number;       // to pay in full after starting a purchase
  offerExpiryHours: number;
  quoteLockHours: number;         // accepted price stays valid
  codeExpiryHours: number;
  codeMaxAttempts: number;
  codeMaxIssues: number;
  acceptanceWindowDays: number;   // reminders only: a dispute or silence never releases money automatically
  maxDiscountPct: number;
  maxInstallments: number;
};
export type AutoConfig = {
  version: number;
  countries: Record<string, CountryAuto>;
  featuredListings: boolean;      // optional paid placement (off: no product yet)
  verification: { DEALERSHIP: string[]; PRIVATE: string[] };
  priceIntelMinComparables: number;
};
export const COUNTRY_DEFAULTS: CountryAuto = {
  enabled: false, paymentsEnabled: false, maxTxnMinor: 1_000_000, maxTxnByProvider: {}, commissionPct: 3, platformFeeMinor: 10_000,
  reservationHours: 72, offerExpiryHours: 24, quoteLockHours: 48, codeExpiryHours: 24, codeMaxAttempts: 3, codeMaxIssues: 5,
  acceptanceWindowDays: 7, maxDiscountPct: 30, maxInstallments: 60,
};
export const AUTO_DEFAULTS: AutoConfig = {
  version: 1, countries: { ZM: { ...COUNTRY_DEFAULTS } }, featuredListings: false,
  verification: { DEALERSHIP: ["registration_certificate", "rep_id", "yard_photo"], PRIVATE: ["owner_id"] }, priceIntelMinComparables: 3,
};
const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);
export function autoWithDefaults(raw: unknown): AutoConfig {
  const s = isObj(raw) ? raw : {};
  const countries: Record<string, CountryAuto> = {};
  for (const [cc, v] of Object.entries(isObj(s.countries) ? s.countries : AUTO_DEFAULTS.countries)) {
    countries[cc] = { ...COUNTRY_DEFAULTS, ...(isObj(v) ? v : {}) };
  }
  return { ...AUTO_DEFAULTS, ...s, countries, verification: { ...AUTO_DEFAULTS.verification, ...(isObj(s.verification) ? s.verification : {}) } };
}
export const countryCfg = (c: AutoConfig, cc: string): CountryAuto => c.countries[cc] ?? { ...COUNTRY_DEFAULTS };

export function autoConfigProblems(c: AutoConfig): string[] {
  const p: string[] = [];
  for (const [cc, x] of Object.entries(c.countries)) {
    if (!/^[A-Z]{2}$/.test(cc)) p.push(`${cc}: not a country code.`);
    if (!(x.maxTxnMinor > 0)) p.push(`${cc}: the per-transaction limit must be above zero.`);
    for (const [prov, v] of Object.entries(x.maxTxnByProvider ?? {})) if (!(Number(v) > 0)) p.push(`${cc}: the ${prov} limit must be above zero.`);
    if (!(x.commissionPct >= 0 && x.commissionPct <= MAX_COMMISSION_PCT.sales)) p.push(`${cc}: commission must be between 0% and ${MAX_COMMISSION_PCT.sales}%.`);
    if (x.platformFeeMinor < 0) p.push(`${cc}: the platform fee can't be negative.`);
    for (const [k, v] of Object.entries(x.serviceCommissionPct ?? {})) if (v < 0 || v > 50) p.push(`${cc}: ${k} service commission must be between 0% and 50%.`);
    if (x.reservationHours < 1 || x.reservationHours > 720) p.push(`${cc}: the reservation period must be 1–720 hours.`);
    if (x.offerExpiryHours < 1 || x.offerExpiryHours > 168) p.push(`${cc}: offers must expire within 1–168 hours.`);
    if (x.quoteLockHours < 1 || x.quoteLockHours > 336) p.push(`${cc}: the price lock must be 1–336 hours.`);
    if (x.codeExpiryHours < 1 || x.codeExpiryHours > 168) p.push(`${cc}: delivery codes must expire within 1–168 hours.`);
    if (x.codeMaxAttempts < 1 || x.codeMaxAttempts > 10) p.push(`${cc}: wrong-code attempts must be 1–10.`);
    if (x.maxDiscountPct < 0 || x.maxDiscountPct > 90) p.push(`${cc}: the largest discount shown must be 0–90%.`);
    if (x.maxInstallments < 1 || x.maxInstallments > 500) p.push(`${cc}: installments must be 1–500.`);
  }
  return p;
}

/** The platform's per-transaction cap for a provider: the provider-specific limit if set, else the country limit — whichever is lower. */
export function txnLimit(c: CountryAuto, provider?: string | null, gatewayMaxMinor?: number | null): number {
  const caps = [c.maxTxnMinor];
  const p = provider ? Number(c.maxTxnByProvider?.[provider.toLowerCase()]) : NaN;
  if (p > 0) caps.push(p);
  if (gatewayMaxMinor && gatewayMaxMinor > 0) caps.push(gatewayMaxMinor);
  return Math.min(...caps);
}

/* ------------------------------------------------------------------ installments */

/** Splits a total into payments no larger than the limit, full payments first: K24,000 at K10,000 → 10,000 + 10,000 + 4,000. */
export function splitInstallments(totalMinor: number, maxMinor: number): number[] {
  if (!Number.isInteger(totalMinor) || totalMinor <= 0) throw new Error("total must be a positive integer");
  if (!Number.isInteger(maxMinor) || maxMinor <= 0) throw new Error("limit must be a positive integer");
  const out: number[] = [];
  let left = totalMinor;
  while (left > 0) { const a = Math.min(maxMinor, left); out.push(a); left -= a; }
  return out;
}
/**
 * The amount of the next payment. Never above the provider limit or the balance, and never leaving a balance too small
 * to pay (below `minMinor`): K10,000.50 at K10,000 → 9,900.50, then 100. `askedMinor` lets the buyer pay less.
 */
export function nextPayment(totalMinor: number, receivedMinor: number, maxMinor: number, askedMinor?: number | null, minMinor = 10_000): number {
  const left = Math.max(0, totalMinor - receivedMinor);
  if (left <= 0) return 0;
  const min = Math.min(minMinor, Math.max(1, Math.floor(maxMinor / 2)));
  let amt = Math.min(left, maxMinor);
  if (askedMinor && askedMinor > 0) amt = Math.min(amt, Math.max(Math.round(askedMinor), Math.min(min, left)));
  const rest = left - amt;
  if (rest > 0 && rest < min) amt = left - min >= min ? left - min : left; // left < 2 × min fits the limit: pay it all
  return amt;
}
/** The next payment to ask for: the limit or whatever is left, never more, and never leaving an unpayable remainder. */
export const nextInstallment = (totalMinor: number, receivedMinor: number, maxMinor: number) => nextPayment(totalMinor, receivedMinor, maxMinor);
/** The whole schedule at the limit, with the same rule: K24,000 at K10,000 → 10,000 + 10,000 + 4,000. */
export function planPayments(totalMinor: number, maxMinor: number, minMinor = 10_000): number[] {
  if (!Number.isInteger(totalMinor) || totalMinor <= 0) throw new Error("total must be a positive integer");
  if (!Number.isInteger(maxMinor) || maxMinor <= 0) throw new Error("limit must be a positive integer");
  const out: number[] = [];
  for (let paid = 0; paid < totalMinor;) { const a = nextPayment(totalMinor, paid, maxMinor, null, minMinor); out.push(a); paid += a; }
  return out;
}

/** Received-so-far from confirmed receipts only (pending and failed attempts never count). */
export function paymentProgress(totalMinor: number, payments: { amountMinor: number; status: string }[]) {
  const confirmed = payments.filter((p) => p.status === "CONFIRMED");
  const received = confirmed.reduce((s, p) => s + p.amountMinor, 0);
  const applied = Math.min(received, totalMinor);
  return { receivedMinor: applied, excessMinor: Math.max(0, received - totalMinor), balanceMinor: Math.max(0, totalMinor - received), confirmedCount: confirmed.length,
    pct: totalMinor > 0 ? Math.floor((applied / totalMinor) * 100) : 0, funded: received >= totalMinor };
}

/* ------------------------------------------------------------------ pricing and discounts */

/**
 * The discount shown to buyers is always worked out from the two prices, rounded down (never overstated). A discount
 * larger than the country's maximum, or a "was" price at or below the selling price, isn't shown at all.
 */
export function discountOf(originalMinor: number | null | undefined, priceMinor: number, maxPct: number) {
  if (!originalMinor || originalMinor <= priceMinor || priceMinor <= 0) return { show: false as const, pct: 0, amountMinor: 0, problem: null as string | null };
  const pct = Math.floor(((originalMinor - priceMinor) / originalMinor) * 100);
  if (pct < 1) return { show: false as const, pct: 0, amountMinor: 0, problem: null };
  if (pct > maxPct) return { show: false as const, pct, amountMinor: originalMinor - priceMinor, problem: `A discount above ${maxPct}% can't be shown. Check the original price.` };
  return { show: true as const, pct, amountMinor: originalMinor - priceMinor, problem: null };
}

/** Pricing rules for a listing save. The private minimum is never above the selling price. */
export function pricingProblems(p: { priceMinor: number; originalMinor?: number | null; minPriceMinor?: number | null; negotiable: boolean }, maxPct: number): string[] {
  const out: string[] = [];
  if (!Number.isInteger(p.priceMinor) || p.priceMinor <= 0) out.push("Enter the selling price.");
  if (p.originalMinor != null && p.originalMinor > 0 && p.originalMinor < p.priceMinor) out.push("The original price can't be lower than the selling price.");
  const d = discountOf(p.originalMinor, p.priceMinor, maxPct);
  if (d.problem) out.push(d.problem);
  if (p.minPriceMinor != null && p.minPriceMinor > 0) {
    if (p.minPriceMinor > p.priceMinor) out.push("Your lowest acceptable price can't be above the selling price.");
    if (!p.negotiable) out.push("A lowest acceptable price only applies when the price is negotiable.");
  }
  return out;
}

/* ------------------------------------------------------------------ services and quotations */

export type Service = { id: string; kind: ServiceKind; name: string; description: string; priceMinor: number; provider: string; payee: "DEALER" | "THIRD_PARTY";
  mandatory: boolean; days: number; active: boolean };
export function serviceProblems(s: Partial<Service>): string[] {
  const p: string[] = [];
  if (!s.kind || !SERVICE_KINDS.includes(s.kind)) p.push("Choose the type of service.");
  if (!s.name || s.name.trim().length < 3) p.push("Give the service a name.");
  if (!Number.isInteger(s.priceMinor) || (s.priceMinor ?? -1) < 0) p.push("Enter the service price.");
  if (s.payee !== "DEALER" && s.payee !== "THIRD_PARTY") p.push("Say who is paid for the service.");
  if (s.payee === "THIRD_PARTY" && (!s.provider || s.provider.trim().length < 2)) p.push("Name the third-party provider.");
  if (!Number.isInteger(s.days) || (s.days ?? -1) < 0 || (s.days ?? 0) > 365) p.push("Estimated completion must be 0–365 days.");
  return p;
}

export type QuoteLine = { kind: "vehicle" | ServiceKind; serviceId?: string; label: string; amountMinor: number; payee: "DEALER" | "THIRD_PARTY"; provider?: string };
/** A quotation: the vehicle price plus only the services the buyer ticked (mandatory ones always included), each on its own line. */
export function buildQuote(vehicle: { label: string; priceMinor: number }, services: Service[], selectedIds: string[]) {
  // Transport is only ever added because the buyer chose it, even if the dealer marked it as always included.
  const chosen = services.filter((s) => s.active && ((s.mandatory && s.kind !== "delivery") || selectedIds.includes(s.id)));
  const lines: QuoteLine[] = [{ kind: "vehicle", label: vehicle.label, amountMinor: vehicle.priceMinor, payee: "DEALER" },
    ...chosen.map((s) => ({ kind: s.kind, serviceId: s.id, label: s.name, amountMinor: s.priceMinor, payee: s.payee, provider: s.provider }))];
  const servicesMinor = chosen.reduce((t, s) => t + s.priceMinor, 0);
  return { lines, vehicleMinor: vehicle.priceMinor, servicesMinor, totalMinor: vehicle.priceMinor + servicesMinor,
    dealerServicesMinor: chosen.filter((s) => s.payee === "DEALER").reduce((t, s) => t + s.priceMinor, 0),
    thirdPartyMinor: chosen.filter((s) => s.payee === "THIRD_PARTY").reduce((t, s) => t + s.priceMinor, 0) };
}

/* ------------------------------------------------------------------ settlement */

/** The commission rate on one dealer-provided service. No table (or an empty one, as on older orders) = none. */
export const serviceRate = (t: Record<string, number> | null | undefined, kind: string) => Number(t?.[kind] ?? t?.default ?? 0);

/**
 * What leaves escrow on a completed sale. Vehicle price and dealer services go to the dealer's Selo Ledger after the
 * commission (on the vehicle price), any service commissions and the platform fee; third-party services are owed to
 * their providers and never reach the dealer. Every minor unit received is accounted for exactly once.
 */
export type SaleTerms = Pick<CountryAuto, "commissionPct" | "platformFeeMinor">;
/** What an order keeps for life. serviceCommissionPct: rate on the dealer's services ("default", or per kind on older orders). */
export type FeeSnapshot = SaleTerms & { serviceCommissionPct?: Record<string, number> | null };
/** For offers and quotations made before terms were stored with them. Stays as it is even if the defaults change. */
export const LEGACY_SALE_TERMS: SaleTerms = { commissionPct: 3, platformFeeMinor: 10_000 };
/** What the seller keeps of a car price alone. */
export const saleSplit = (priceMinor: number, t: SaleTerms) => settlement([{ kind: "vehicle", label: "", amountMinor: priceMinor, payee: "DEALER" } as QuoteLine], t);
export function settlement(lines: QuoteLine[], c: FeeSnapshot) {
  const vehicle = lines.filter((l) => l.kind === "vehicle").reduce((s, l) => s + l.amountMinor, 0);
  const dealerSvc = lines.filter((l) => l.kind !== "vehicle" && l.payee === "DEALER");
  const thirdParty = lines.filter((l) => l.kind !== "vehicle" && l.payee === "THIRD_PARTY");
  const dealerServicesMinor = dealerSvc.reduce((s, l) => s + l.amountMinor, 0);
  const thirdPartyMinor = thirdParty.reduce((s, l) => s + l.amountMinor, 0);
  const commissionMinor = Math.round((vehicle * c.commissionPct) / 100);
  const serviceCommissionMinor = dealerSvc.reduce((s, l) => s + Math.round((l.amountMinor * serviceRate(c.serviceCommissionPct, l.kind)) / 100), 0);
  const gross = vehicle + dealerServicesMinor;
  const platformFeeMinor = Math.min(c.platformFeeMinor, Math.max(0, gross - commissionMinor - serviceCommissionMinor));
  const netMinor = gross - commissionMinor - serviceCommissionMinor - platformFeeMinor;
  return { vehicleMinor: vehicle, dealerServicesMinor, thirdPartyMinor, commissionMinor, serviceCommissionMinor, platformFeeMinor, netMinor,
    platformMinor: commissionMinor + serviceCommissionMinor + platformFeeMinor, totalMinor: vehicle + dealerServicesMinor + thirdPartyMinor,
    thirdParty: thirdParty.map((l) => ({ label: l.label, provider: l.provider ?? "", amountMinor: l.amountMinor, serviceId: l.serviceId ?? null })) };
}

/** Split of an admin-decided partial outcome: the buyer gets refundMinor back and the rest settles as normal, in proportion. */
export function partialOutcome(totalMinor: number, refundMinor: number) {
  if (!Number.isInteger(refundMinor) || refundMinor < 0 || refundMinor > totalMinor) throw new Error("refund must be between 0 and the amount held");
  return { refundMinor, releaseMinor: totalMinor - refundMinor, releaseShare: totalMinor > 0 ? (totalMinor - refundMinor) / totalMinor : 0 };
}

/* ------------------------------------------------------------------ escrow release */

export type ReleaseState = { status: OrderStatus; receivedMinor: number; totalMinor: number; handoverStartedAtMs?: number | null; acceptedAtMs?: number | null;
  disputeOpen?: boolean; hold?: string | null; escrowStatus?: string };
/** Every condition for releasing a vehicle sale's escrow. The code is checked separately and is never enough alone. */
export function releaseProblems(o: ReleaseState): string[] {
  const p: string[] = [];
  if (o.receivedMinor < o.totalMinor) p.push("not_fully_paid");
  if (!o.handoverStartedAtMs) p.push("handover_not_started");
  if (!o.acceptedAtMs) p.push("buyer_not_accepted");
  if (o.disputeOpen || o.status === "DISPUTED") p.push("dispute_open");
  if (o.hold) p.push("on_hold");
  if (o.escrowStatus !== "LOCKED") p.push("escrow_not_locked");
  if (!["ACCEPTED"].includes(o.status)) p.push("wrong_status");
  return p;
}
export const RELEASE_HELP: Record<string, string> = { not_fully_paid: "The full price hasn't been received yet.", handover_not_started: "Start the handover first.",
  buyer_not_accepted: "The buyer hasn't accepted the car yet.", dispute_open: "There's an open dispute on this order.", on_hold: "This order is on hold by SeloNaChipa.",
  escrow_not_locked: "The money isn't locked in escrow.", wrong_status: "This order can't be completed now." };

/** A 6-digit code without obvious patterns (000000, 123456, 111111…). */
export function isTrivialCode6(c: string) {
  if (!/^\d{6}$/.test(c)) return true;
  if (/^(\d)\1{5}$/.test(c)) return true;
  const asc = "0123456789012345", desc = "9876543210987654";
  return asc.includes(c) || desc.includes(c) || /^(\d\d)\1\1$/.test(c) || /^(\d{3})\1$/.test(c);
}

/* ------------------------------------------------------------------ order state machine */

export const ORDER_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  RESERVED: ["PART_PAID", "FUNDED", "EXPIRED", "CANCELLED", "PAYMENT_OVERDUE"],
  PART_PAID: ["FUNDED", "PAYMENT_OVERDUE", "CANCELLED", "REFUNDED"],
  PAYMENT_OVERDUE: ["PART_PAID", "FUNDED", "REFUNDED", "CANCELLED"],
  FUNDED: ["HANDOVER_STARTED", "DISPUTED", "REFUNDED", "PARTLY_REFUNDED"],
  HANDOVER_STARTED: ["ACCEPTED", "DISPUTED", "FUNDED"],
  ACCEPTED: ["COMPLETED", "DISPUTED"],
  DISPUTED: ["COMPLETED", "REFUNDED", "PARTLY_REFUNDED", "FUNDED", "HANDOVER_STARTED"],
  COMPLETED: [], REFUNDED: [], PARTLY_REFUNDED: [], CANCELLED: [], EXPIRED: [],
};
export const canMove = (from: OrderStatus, to: OrderStatus) => ORDER_TRANSITIONS[from]?.includes(to) ?? false;

/** The vehicle's status that follows an order's status. */
export function vehicleStatusFor(o: OrderStatus): VehicleStatus | null {
  if (["RESERVED", "PART_PAID", "PAYMENT_OVERDUE"].includes(o)) return "RESERVED";
  if (o === "FUNDED") return "PAID";
  if (["HANDOVER_STARTED", "ACCEPTED", "DISPUTED"].includes(o)) return "AWAITING_DELIVERY";
  if (o === "COMPLETED" || o === "PARTLY_REFUNDED") return "SOLD";
  if (["REFUNDED", "CANCELLED", "EXPIRED"].includes(o)) return "AVAILABLE";
  return null;
}

/* ------------------------------------------------------------------ negotiation */

export type Offer = { amountMinor: number; by: "BUYER" | "DEALER"; status: "OPEN" | "ACCEPTED" | "REJECTED" | "COUNTERED" | "EXPIRED" | "WITHDRAWN"; expiresAtMs: number; round: number };
export function offerProblems(amountMinor: number, askingMinor: number, negotiable: boolean, by: "BUYER" | "DEALER"): string | null {
  if (!Number.isInteger(amountMinor) || amountMinor <= 0) return "Enter an amount.";
  if (!negotiable && by === "BUYER") return "This car has a fixed price.";
  if (amountMinor > askingMinor) return by === "BUYER" ? "Your offer is above the asking price — just buy it at the asking price." : "A counter-offer can't be above the asking price.";
  if (by === "BUYER" && amountMinor < Math.round(askingMinor * 0.5)) return "Offers below half the asking price aren't sent to the dealer.";
  return null;
}
/**
 * Suggested counter-offer for the dealer (never sent automatically): roughly two-thirds of the way back toward the
 * asking price, never under the dealer's private minimum, rounded to a clean amount.
 */
export function suggestCounter(askingMinor: number, offerMinor: number, minPrivateMinor?: number | null, roundTo = 100_000): number {
  let s = offerMinor + Math.round((askingMinor - offerMinor) * 0.6);
  if (minPrivateMinor && s < minPrivateMinor) s = minPrivateMinor;
  s = Math.round(s / roundTo) * roundTo;
  return Math.min(askingMinor, Math.max(offerMinor, s));
}

/* ------------------------------------------------------------------ price intelligence */

export type Comparable = { make: string; model: string; year: number; mileageKm: number; condition: string; priceMinor: number; town?: string; id?: string };
export type PriceLabel = "BELOW_MARKET" | "FAIR" | "ABOVE_MARKET" | "INSUFFICIENT_DATA";
export const PRICE_LABEL_TEXT: Record<PriceLabel, string> = { BELOW_MARKET: "Below market", FAIR: "Fair price", ABOVE_MARKET: "Above market", INSUFFICIENT_DATA: "Not enough data" };
/**
 * Indicative only: compares with live listings of the same make and model within two model years, adjusting nothing
 * it can't justify. Fewer than the configured number of comparables → "not enough data".
 */
export function priceIntel(t: Comparable, pool: Comparable[], minComparables = 3) {
  const comps = pool.filter((c) => c.id !== t.id && c.make.toLowerCase() === t.make.toLowerCase() && c.model.toLowerCase() === t.model.toLowerCase()
    && Math.abs(c.year - t.year) <= 2 && c.condition === t.condition && Math.abs(c.mileageKm - t.mileageKm) <= 80_000);
  if (comps.length < minComparables) return { label: "INSUFFICIENT_DATA" as PriceLabel, n: comps.length, medianMinor: null, lowMinor: null, highMinor: null };
  const ps = comps.map((c) => c.priceMinor).sort((a, b) => a - b);
  const q = (f: number) => ps[Math.min(ps.length - 1, Math.max(0, Math.round(f * (ps.length - 1))))];
  const median = q(0.5);
  const label: PriceLabel = t.priceMinor < median * 0.9 ? "BELOW_MARKET" : t.priceMinor > median * 1.1 ? "ABOVE_MARKET" : "FAIR";
  return { label, n: comps.length, medianMinor: median, lowMinor: q(0.2), highMinor: q(0.8) };
}

/* ------------------------------------------------------------------ search */

export type Filters = { countryCode?: string; province?: string; town?: string; make?: string; model?: string; yearMin?: number; yearMax?: number;
  priceMin?: number; priceMax?: number; body?: string; transmission?: string; fuel?: string; engineMin?: number; engineMax?: number; mileageMax?: number;
  condition?: string; drivetrain?: string; registration?: string; discounted?: boolean; negotiable?: boolean; verifiedOnly?: boolean; availableOnly?: boolean; q?: string };

export type SearchDoc = { countryCode: string; province?: string; town?: string; make: string; model: string; year: number; priceMinor: number; originalMinor?: number | null;
  body: string; transmission: string; fuel: string; engineCc: number; mileageKm: number; condition: string; drivetrain: string; registration: string;
  negotiable: boolean; dealerVerified: boolean; status: string; discountShown?: boolean; keywords?: string[] };
const eqi = (a?: string, b?: string) => !b || (a ?? "").toLowerCase() === b.toLowerCase();
export function matches(v: SearchDoc, f: Filters): boolean {
  if (f.countryCode && v.countryCode !== f.countryCode) return false;
  if (!eqi(v.province, f.province) || !eqi(v.town, f.town) || !eqi(v.make, f.make) || !eqi(v.model, f.model) || !eqi(v.body, f.body)) return false;
  if (!eqi(v.transmission, f.transmission) || !eqi(v.fuel, f.fuel) || !eqi(v.condition, f.condition) || !eqi(v.drivetrain, f.drivetrain) || !eqi(v.registration, f.registration)) return false;
  if (f.yearMin && v.year < f.yearMin) return false;
  if (f.yearMax && v.year > f.yearMax) return false;
  if (f.priceMin && v.priceMinor < f.priceMin) return false;
  if (f.priceMax && v.priceMinor > f.priceMax) return false;
  if (f.engineMin && v.engineCc < f.engineMin) return false;
  if (f.engineMax && v.engineCc > f.engineMax) return false;
  if (f.mileageMax && v.mileageKm > f.mileageMax) return false;
  if (f.discounted && !v.discountShown) return false;
  if (f.negotiable && !v.negotiable) return false;
  if (f.verifiedOnly && !v.dealerVerified) return false;
  if (f.availableOnly && v.status !== "AVAILABLE") return false;
  if (f.q) {
    const hay = [v.make, v.model, v.body, v.fuel, v.transmission, v.town, String(v.year), ...(v.keywords ?? [])].join(" ").toLowerCase();
    if (!f.q.toLowerCase().split(/\s+/).filter((w) => w.length > 1).every((w) => hay.includes(w))) return false;
  }
  return true;
}

/**
 * Natural-language search ("Toyota SUV under K300,000 in Lusaka", "automatic SUVs with less than 100,000 km") into
 * filters. Deterministic, so it works with or without an AI provider; unknown words become a keyword query.
 */
export function parseQuery(text: string, towns: string[] = [], currencyPrefix = "K"): Filters {
  const f: Filters = {};
  let t = ` ${text.toLowerCase().replace(/[,]/g, "")} `;
  const money = (s: string) => { const m = /([\d.]+)\s*(k|m)?\b/.exec(s); if (!m) return null; let v = Number(m[1]); if (m[2] === "k") v *= 1_000; if (m[2] === "m") v *= 1_000_000; return Math.round(v * 100); };
  const cur = currencyPrefix.toLowerCase();
  const km = /(?:less than|under|below|max)\s*([\d.]+)\s*(k)?\s*(?:km|kilomet)/.exec(t);
  if (km) { f.mileageMax = Math.round(Number(km[1]) * (km[2] ? 1000 : 1)); t = t.replace(km[0], " "); }
  const under = new RegExp(`(?:under|below|less than|max|up to|cheaper than|<)\\s*(?:${cur}\\s*)?([\\d.]+\\s*(?:k|m)?)(?![\\d.]|\\s*km)`).exec(t);
  if (under) { f.priceMax = money(under[1]) ?? undefined; t = t.replace(under[0], " "); }
  const over = new RegExp(`(?:over|above|more than|from|min)\\s*(?:${cur}\\s*)?([\\d.]+\\s*(?:k|m)?)(?![\\d.]|\\s*km)`).exec(t);
  if (over) { f.priceMin = money(over[1]) ?? undefined; t = t.replace(over[0], " "); }
  const yr = /(?:(?:from|after|newer than)\s+)?\b(19[89]\d|20[0-4]\d)\b\s*(or newer|and newer|\+|or later)?/.exec(t);
  if (yr) { if (yr[2] || /from|after|newer/.test(yr[0])) f.yearMin = Number(yr[1]); else { f.yearMin = Number(yr[1]); f.yearMax = Number(yr[1]); } t = t.replace(yr[0], " "); }
  for (const m of MAKES) if (m !== "Other" && t.includes(` ${m.toLowerCase()} `)) { f.make = m; t = t.replace(` ${m.toLowerCase()} `, " "); break; }
  const bodies: [RegExp, string][] = [[/\bsuvs?\b/, "SUV"], [/\bsedans?\b|\bsaloons?\b/, "Sedan"], [/\bhatchbacks?\b|\bhatch\b/, "Hatchback"], [/\bpick-?ups?\b|\bbakkies?\b/, "Pickup"],
    [/\bvans?\b/, "Van"], [/\bminibus(es)?\b/, "Minibus"], [/\btrucks?\b|\blorr(y|ies)\b/, "Truck"], [/\bwagons?\b/, "Station wagon"]];
  for (const [re, b] of bodies) if (re.test(t)) { f.body = b; t = t.replace(re, " "); break; }
  if (/\bautomatic\b|\bauto\b/.test(t)) { f.transmission = "Automatic"; t = t.replace(/\bautomatic\b|\bauto\b/, " "); }
  else if (/\bmanual\b/.test(t)) { f.transmission = "Manual"; t = t.replace(/\bmanual\b/, " "); }
  for (const fu of FUELS) if (new RegExp(`\\b${fu.toLowerCase()}\\b`).test(t)) { f.fuel = fu; t = t.replace(new RegExp(`\\b${fu.toLowerCase()}\\b`), " "); break; }
  if (/\bfuel[- ]efficient\b|\beconomical\b/.test(t)) { f.engineMax = 1_500; t = t.replace(/\bfuel[- ]efficient\b|\beconomical\b/, " "); }
  if (/\b4x4\b|\b4wd\b/.test(t)) { f.drivetrain = "4WD"; t = t.replace(/\b4x4\b|\b4wd\b/, " "); }
  if (/\bdiscount(ed|s)?\b|\bdeals?\b|\bon sale\b/.test(t)) { f.discounted = true; t = t.replace(/\bdiscount(ed|s)?\b|\bdeals?\b|\bon sale\b/, " "); }
  if (/\bverified( dealers?)?\b/.test(t)) { f.verifiedOnly = true; t = t.replace(/\bverified( dealers?)?\b/, " "); }
  if (/\bnegotiable\b/.test(t)) { f.negotiable = true; t = t.replace(/\bnegotiable\b/, " "); }
  if (/\bbrand new\b|\bnew\b/.test(t)) { f.condition = "Brand new"; t = t.replace(/\bbrand new\b|\bnew\b/, " "); }
  else if (/\bused\b|\bsecond[- ]hand\b/.test(t)) { f.condition = "Used"; t = t.replace(/\bused\b|\bsecond[- ]hand\b/, " "); }
  for (const town of [...towns].sort((a, b) => b.length - a.length)) if (t.includes(` ${town.toLowerCase()} `)) { f.town = town; t = t.replace(` ${town.toLowerCase()} `, " "); break; }
  const rest = t.replace(/\b(in|a|an|the|with|for|show|me|find|cars?|vehicles?|for sale|i need|need|want|looking|of|or|and|business|use|from|dealers?|less|than|km|kilometres?|newer|below|under)\b/g, " ")
    .replace(/[^a-z0-9\- ]/g, " ").replace(/\s+/g, " ").trim();
  if (rest) {
    if (f.make && !f.model) { f.model = rest.split(" ")[0].replace(/^./, (c) => c.toUpperCase()); const more = rest.split(" ").slice(1).join(" "); if (more) f.q = more; }
    else f.q = rest;
  }
  return f;
}

/* ------------------------------------------------------------------ specifications */

export type Specs = { make: string; model: string; year: number; body: string; transmission: string; fuel: string; engineCc: number; mileageKm: number;
  drivetrain: string; steering: string; colour: string; interiorColour?: string; condition: string; registration: string; trim?: string;
  previousOwners?: number | null; accidentHistory?: string; serviceHistory?: string; importCountry?: string; importYear?: number | null;
  customs?: string; fitness?: string; insurance?: string; defects?: string; warranty?: string; notes?: string };

const one = <T extends readonly string[]>(list: T, v: unknown): T[number] | null => (list as readonly string[]).find((x) => x.toLowerCase() === String(v ?? "").trim().toLowerCase()) as T[number] ?? null;
const clean = (v: unknown, max = 80) => String(v ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);

/** Validates and normalises the structured specification. Returns the cleaned specs and plain-language problems. */
export function cleanSpecs(raw: Record<string, unknown>, nowYear = new Date().getFullYear()): { specs: Specs; problems: string[] } {
  const p: string[] = [];
  const make = clean(raw.make, 40), model = clean(raw.model, 40);
  const year = Math.round(Number(raw.year));
  const engineCc = Math.round(Number(raw.engineCc));
  const mileageKm = Math.round(Number(raw.mileageKm));
  if (make.length < 2) p.push("Enter the make.");
  if (model.length < 1) p.push("Enter the model.");
  if (!(year >= 1960 && year <= nowYear + 1)) p.push("Enter a valid year.");
  const body = one(BODY_TYPES, raw.body), transmission = one(TRANSMISSIONS, raw.transmission), fuel = one(FUELS, raw.fuel), drivetrain = one(DRIVETRAINS, raw.drivetrain);
  const steering = one(STEERING, raw.steering), condition = one(CONDITIONS, raw.condition), registration = one(REG_STATUSES, raw.registration);
  if (!body) p.push("Choose the body type.");
  if (!transmission) p.push("Choose the transmission.");
  if (!fuel) p.push("Choose the fuel type.");
  if (!drivetrain) p.push("Choose the drivetrain.");
  if (!steering) p.push("Choose the steering side.");
  if (!condition) p.push("Choose the condition.");
  if (!registration) p.push("Choose the registration status.");
  if (fuel !== "Electric" && !(engineCc >= 50 && engineCc <= 20_000)) p.push("Enter the engine capacity in cc.");
  if (!(mileageKm >= 0 && mileageKm <= 2_000_000)) p.push("Enter the mileage in km.");
  if (condition === "Brand new" && mileageKm > 500) p.push("A brand-new car can't have more than 500 km.");
  const colour = clean(raw.colour, 30);
  if (!colour) p.push("Enter the colour.");
  const owners = raw.previousOwners === null || raw.previousOwners === undefined || raw.previousOwners === "" ? null : Math.round(Number(raw.previousOwners));
  const specs: Specs = { make, model, year, body: body ?? "", transmission: transmission ?? "", fuel: fuel ?? "", engineCc: fuel === "Electric" ? Math.max(0, engineCc || 0) : engineCc,
    mileageKm, drivetrain: drivetrain ?? "", steering: steering ?? "", colour, interiorColour: clean(raw.interiorColour, 30), condition: condition ?? "", registration: registration ?? "",
    trim: clean(raw.trim, 40), previousOwners: owners != null && owners >= 0 && owners < 30 ? owners : null, accidentHistory: clean(raw.accidentHistory, 300),
    serviceHistory: clean(raw.serviceHistory, 300), importCountry: clean(raw.importCountry, 40), importYear: Number(raw.importYear) >= 1960 ? Math.round(Number(raw.importYear)) : null,
    customs: one(CUSTOMS, raw.customs) ?? "", fitness: one(FITNESS, raw.fitness) ?? "", insurance: one(INSURANCE, raw.insurance) ?? "",
    defects: clean(raw.defects, 600), warranty: clean(raw.warranty, 200), notes: clean(raw.notes, 600) };
  return { specs, problems: p };
}

/** Plain title: "2017 Toyota Fortuner 2.8 GD-6". */
export const titleOf = (s: Pick<Specs, "year" | "make" | "model" | "trim">) => [s.year, s.make, s.model, s.trim].filter(Boolean).join(" ");

/* ------------------------------------------------------------------ AI advert guard-rails */

/**
 * Factual description built only from the specification — used when no AI is available, and as the ground truth the
 * AI's text is checked against.
 */
export function templateAd(s: Specs, place: string, verified: boolean) {
  const engine = s.fuel === "Electric" ? "electric" : `${(s.engineCc / 1000).toFixed(1)} ${s.fuel.toLowerCase()}`;
  const bits = [`${s.colour} ${s.year} ${s.make} ${s.model}${s.trim ? ` ${s.trim}` : ""}`, `${engine}, ${s.transmission.toLowerCase()}, ${s.drivetrain}`,
    `${s.mileageKm.toLocaleString("en-GB")} km`, `${s.steering.toLowerCase()} drive`, s.registration.toLowerCase()];
  const extras: string[] = [];
  if (s.serviceHistory) extras.push(`service history: ${s.serviceHistory}`);
  if (s.defects) extras.push(`known issues: ${s.defects}`);
  const description = `${bits.join(", ")}.${extras.length ? ` ${extras.map((e) => e[0].toUpperCase() + e.slice(1)).join(". ")}.` : ""} Viewing in ${place}${verified ? " at a verified dealer" : ""}.`;
  const keywords = [s.make, `${s.make} ${s.model}`, s.body, `${s.fuel} ${s.body}`, place, s.drivetrain === "4WD" ? "4x4" : s.drivetrain, String(s.year)].filter(Boolean);
  return { headline: titleOf(s).slice(0, 60), description: description.slice(0, 900), keywords: [...new Set(keywords.map((k) => k.trim()))].slice(0, 8) };
}

const NUM = /\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g;
/**
 * Honesty checks on advert text against the specification: every number must come from the listing, and claims the
 * listing doesn't support (accident-free, full service history, warranty, low mileage on a high-mileage car…) are refused.
 */
export function honestyProblems(text: string, s: Specs, priceMinor: number, originalMinor?: number | null): string[] {
  const p: string[] = [];
  const lower = text.toLowerCase();
  const allowed = new Set<string>();
  const add = (n: number | null | undefined) => { if (n == null || !Number.isFinite(n)) return; allowed.add(String(n)); allowed.add(String(Math.round(n / 1000))); };
  [s.year, s.engineCc, s.mileageKm, s.previousOwners ?? null, s.importYear ?? null, priceMinor / 100, originalMinor ? originalMinor / 100 : null].forEach(add);
  if (s.engineCc) { allowed.add((s.engineCc / 1000).toFixed(1)); allowed.add((s.engineCc / 1000).toFixed(1).replace(".", "")); }
  for (const w of `${s.model} ${s.trim ?? ""} ${s.make} ${s.serviceHistory ?? ""} ${s.defects ?? ""} ${s.notes ?? ""} 4x4 4wd 2wd awd 4×4`.toLowerCase().match(/\d+/g) ?? []) allowed.add(w);
  for (const m of text.match(NUM) ?? []) {
    const n = m.replace(/[,\s]/g, "");
    const base = n.replace(/\.0+$/, "");
    if (!allowed.has(base) && !allowed.has(base.replace(/\./g, "")) && !/^[1-9]$/.test(base)) p.push(`The number "${m.trim()}" isn't in your listing.`);
  }
  const accidentKnown = /none|no accident|never/i.test(s.accidentHistory ?? "");
  if (/accident[- ]free|no accidents?|never (been )?(in an )?accident/.test(lower) && !accidentKnown) p.push("The advert says the car has no accident history, but the listing doesn't.");
  if (/full service history|fsh\b/.test(lower) && !/full/i.test(s.serviceHistory ?? "")) p.push("The advert claims a full service history the listing doesn't state.");
  if (/warrant(y|ied)/.test(lower) && !s.warranty) p.push("The advert mentions a warranty the listing doesn't offer.");
  if (/low mileage/.test(lower) && s.mileageKm > Math.max(1, new Date().getFullYear() - s.year) * 20_000) p.push("\"Low mileage\" doesn't fit this car's mileage.");
  if (/(brand[- ]new|showroom condition|mint condition|like new)/.test(lower) && s.condition !== "Brand new") p.push("The advert describes the car as new or mint; the listing says otherwise.");
  if (/(certified|inspected|guaranteed)/.test(lower)) p.push("The advert implies an inspection or guarantee; dealer adverts can't claim that.");
  if (/(no defects|perfect condition|flawless)/.test(lower) && s.defects) p.push("The advert hides defects you disclosed.");
  const otherMake = MAKES.find((m) => m !== "Other" && m.toLowerCase() !== s.make.toLowerCase() && new RegExp(`\\b${m.toLowerCase()}\\b`).test(lower));
  if (otherMake) p.push(`The advert mentions ${otherMake}, but this is a ${s.make}.`);
  return [...new Set(p)];
}

/* ------------------------------------------------------------------ fraud signals */

export type FraudFlag = { type: string; level: "high" | "medium" | "low"; detail: string };
/** Signals for the moderation queue. None of them blocks a listing on its own; they go to a person. */
export function fraudSignals(v: { priceMinor: number; originalMinor?: number | null; discountBacked?: boolean; mileageKm: number; year: number; photoHashes: string[] },
  ctx: { duplicatePhotoOwners: string[]; intel: { label: PriceLabel; medianMinor: number | null }; dealerNew: boolean; nowYear?: number }): FraudFlag[] {
  const f: FraudFlag[] = [];
  if (ctx.duplicatePhotoOwners.length) f.push({ type: "duplicate_photos", level: "high", detail: `The same photo is on ${ctx.duplicatePhotoOwners.length} other seller's listing(s).` });
  if (ctx.intel.medianMinor && v.priceMinor < ctx.intel.medianMinor * 0.6)
    f.push({ type: "price_far_below_market", level: ctx.dealerNew ? "high" : "medium", detail: `Priced ${Math.round((1 - v.priceMinor / ctx.intel.medianMinor) * 100)}% below comparable cars.` });
  if (v.originalMinor && v.originalMinor > v.priceMinor && !v.discountBacked) f.push({ type: "discount_without_history", level: "medium", detail: "Discount shown without the original price ever being listed here." });
  const age = Math.max(0, (ctx.nowYear ?? new Date().getFullYear()) - v.year);
  if (age >= 5 && v.mileageKm < age * 3_000) f.push({ type: "mileage_implausibly_low", level: "medium", detail: `${v.mileageKm.toLocaleString("en-GB")} km on a ${age}-year-old car.` });
  return f;
}

/* ------------------------------------------------------------------ helpers shared with the UI */

export const statusHelp: Record<OrderStatus, string> = {
  RESERVED: "Reserved for you. Pay in mobile money installments before the deadline.",
  PART_PAID: "Part paid. Every confirmed payment is held in Selo Escrow.",
  PAYMENT_OVERDUE: "The payment deadline passed. The dealer can extend it or release the car; any money you paid is refunded if released.",
  FUNDED: "Fully paid and locked in escrow. The dealer is preparing the car.",
  HANDOVER_STARTED: "The dealer started the handover. Inspect the car, then accept it or report a problem.",
  ACCEPTED: "You accepted the car. Give the dealer your delivery code to complete the sale.",
  COMPLETED: "Sale completed. Escrow released to the dealer.",
  DISPUTED: "Under review. Escrow is locked until SeloNaChipa decides.",
  REFUNDED: "Refunded to your mobile money.", PARTLY_REFUNDED: "Partly refunded after review; the rest was paid to the dealer.",
  CANCELLED: "Cancelled.", EXPIRED: "The reservation expired before any payment.",
};
