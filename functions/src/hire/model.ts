/**
 * SeloNaChipa Car Hire & Fleet — pure rules (no I/O), unit-tested. Phase 1: categories, commercial policies, operator
 * and vehicle states, per-vehicle subscriptions, availability day keys, the booking state machine, quotations and the
 * commission preview. Amounts are integer minor units of the country's currency (ngwee for ZMW).
 *
 * Nothing here holds a price: every subscription price, commission and fee comes from a commercial policy a Super Admin
 * set (and, with maker-checker on, a second admin approved). Operators set their own rental rates.
 */

/* ------------------------------------------------------------------ categories */

/** Suggested category names for a new country (no prices). Super Admin adds, renames, hides and orders them. */
export const SUGGESTED_CATEGORIES = ["Small car", "Sedan", "SUV", "4x4", "Luxury", "Executive", "Pickup", "Van / minibus", "Truck"];
export interface Category { id: string; name: string; active: boolean; sort: number }
export function cleanCategory(v: any): { name: string; active: boolean; sort: number } | string {
  const name = String(v?.name ?? "").trim().replace(/\s+/g, " ").slice(0, 40);
  if (name.length < 2) return "Give the category a name.";
  const sort = Number.isFinite(Number(v?.sort)) ? Math.max(0, Math.min(999, Math.round(Number(v.sort)))) : 100;
  return { name, active: v?.active !== false, sort };
}
export const categoryId = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 40) || "category";

/* ------------------------------------------------------------------ commercial policies */

/**
 * Revenue streams a policy can price. Phase 1 uses the first three; the rest are configurable now and used by later
 * phases (featured listings, cancellations, services, charging, corporate, referrals…).
 */
export const STREAMS = ["vehicle_subscription", "rental_commission", "booking_fee", "featured_listing", "cancellation_fee",
  "delivery_collection_fee", "corporate_booking_fee", "service_commission", "provider_subscription", "charging_commission",
  "installation_referral_fee", "referral_commission"] as const;
export type Stream = (typeof STREAMS)[number];
export const STREAM_LABEL: Record<Stream, string> = {
  vehicle_subscription: "Vehicle subscription", rental_commission: "Rental commission", booking_fee: "Booking fee", featured_listing: "Featured listing",
  cancellation_fee: "Cancellation fee", delivery_collection_fee: "Delivery & collection fee", corporate_booking_fee: "Corporate booking fee",
  service_commission: "Automotive service commission", provider_subscription: "Provider subscription", charging_commission: "Charging commission",
  installation_referral_fee: "Installation referral fee", referral_commission: "Referral commission",
};
/** Car hire and car services carry no commission until a Super Admin sets one (car sales: auto/core.ts COUNTRY_DEFAULTS). Below: the most each can be set to. */
export const DEFAULT_COMMISSION_PCT = 0;
export const MAX_COMMISSION_PCT = { sales: 20, rental_commission: 30, service_commission: 30 } as const;
/** Set by a Super Admin under Automotive commission (auto/commission.ts), not by finance. */
export const isCommission = (s: string): s is "rental_commission" | "service_commission" => s === "rental_commission" || s === "service_commission";
/** Billing periods for subscriptions and rental units for commissions. */
export const SUB_PERIODS = ["MONTHLY", "QUARTERLY", "ANNUAL"] as const;
export type SubPeriod = (typeof SUB_PERIODS)[number];
export const PERIOD_MONTHS: Record<SubPeriod, number> = { MONTHLY: 1, QUARTERLY: 3, ANNUAL: 12 };
export const RENTAL_UNITS = ["HOUR", "DAY", "WEEK", "MONTH"] as const;
export type RentalUnit = (typeof RENTAL_UNITS)[number];
export const UNIT_MS: Record<RentalUnit, number> = { HOUR: 3_600_000, DAY: 86_400_000, WEEK: 7 * 86_400_000, MONTH: 30 * 86_400_000 };

export const POLICY_STATUSES = ["DRAFT", "PENDING_APPROVAL", "ACTIVE", "RETIRED", "REJECTED"] as const;
export type PolicyStatus = (typeof POLICY_STATUSES)[number];
export interface Policy {
  id: string; stream: Stream; countryCode: string; currency: string; categoryId: string | null;
  /** SubPeriod for vehicle_subscription, RentalUnit for rental_commission, else null. */
  period: string | null;
  fixedMinor: number; pct: number; minMinor: number | null; maxMinor: number | null;
  effectiveFromMs: number; effectiveToMs: number | null; status: PolicyStatus; version: number;
  /** Car services only: on the price before tax, and also for services a car dealer provides (auto/commission.ts). */
  beforeTax?: boolean;
  createdBy?: string; approvedBy?: string | null; note?: string | null;
}

/** Validate a draft policy from the back office. Returns the cleaned fields or a problem. */
export function cleanPolicy(v: any, nowMs: number): Omit<Policy, "id" | "status" | "version"> | string {
  const stream = String(v?.stream ?? "") as Stream;
  if (!(STREAMS as readonly string[]).includes(stream)) return "Choose what this price is for.";
  const cc = String(v?.countryCode ?? "").toUpperCase();
  if (!/^[A-Z]{2}$/.test(cc)) return "Choose the country.";
  const currency = String(v?.currency ?? "").toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) return "Choose the currency.";
  const period = v?.period ? String(v.period).toUpperCase() : null;
  const isSub = stream === "vehicle_subscription" || stream === "provider_subscription";
  if (isSub && !(SUB_PERIODS as readonly string[]).includes(period ?? "")) return "Choose monthly, quarterly or annual.";
  if (stream === "rental_commission" && period && !(RENTAL_UNITS as readonly string[]).includes(period)) return "Choose hourly, daily, weekly or monthly rentals (or all).";
  const int = (x: unknown) => (x === null || x === undefined || x === "" ? null : Math.round(Number(x)));
  const fixedMinor = int(v?.fixedMinor) ?? 0, pct = Number(v?.pct ?? 0);
  if (!Number.isFinite(fixedMinor) || fixedMinor < 0 || fixedMinor > 1e10) return "The fixed amount must be zero or more.";
  if (!Number.isFinite(pct) || pct < 0 || pct > 100) return "The percentage must be between 0 and 100.";
  if (isSub && (pct > 0 || fixedMinor <= 0)) return "A subscription is a fixed price above zero.";
  if (isCommission(stream) && pct > MAX_COMMISSION_PCT[stream]) return `This commission can be at most ${MAX_COMMISSION_PCT[stream]}%.`;
  if (fixedMinor === 0 && pct === 0 && !(isCommission(stream) && v?.pct != null && v?.pct !== "")) return "Enter a fixed amount, a percentage, or both.";
  const minMinor = int(v?.minMinor), maxMinor = int(v?.maxMinor);
  if (minMinor !== null && (!Number.isFinite(minMinor) || minMinor < 0)) return "The minimum must be zero or more.";
  if (maxMinor !== null && (!Number.isFinite(maxMinor) || maxMinor <= 0)) return "The maximum must be above zero.";
  if (minMinor !== null && maxMinor !== null && minMinor > maxMinor) return "The minimum can't be above the maximum.";
  const effectiveFromMs = int(v?.effectiveFromMs) ?? nowMs;
  const effectiveToMs = int(v?.effectiveToMs);
  if (effectiveToMs !== null && effectiveToMs <= effectiveFromMs) return "The end date must be after the start date.";
  const categoryId = v?.categoryId ? String(v.categoryId).slice(0, 40) : null;
  return { stream, countryCode: cc, currency, categoryId, period, fixedMinor, pct: Math.round(pct * 100) / 100, minMinor, maxMinor,
    effectiveFromMs, effectiveToMs, note: v?.note ? String(v.note).slice(0, 200) : null };
}

/**
 * The policy in force for a stream: ACTIVE, in its date window, same country (and currency), the most specific match
 * (category + period, then category, then period, then generic); among equals the latest start wins.
 */
export function resolvePolicy(list: Policy[], q: { stream: Stream; countryCode: string; currency: string; categoryId?: string | null; period?: string | null }, atMs: number): Policy | null {
  const fits = list.filter((p) => p.stream === q.stream && p.status === "ACTIVE" && p.countryCode === q.countryCode && p.currency === q.currency
    && p.effectiveFromMs <= atMs && (p.effectiveToMs == null || atMs < p.effectiveToMs)
    && (p.categoryId == null || p.categoryId === (q.categoryId ?? null)) && (p.period == null || p.period === (q.period ?? null)));
  const score = (p: Policy) => (p.categoryId ? 2 : 0) + (p.period ? 1 : 0);
  return fits.sort((a, b) => score(b) - score(a) || b.effectiveFromMs - a.effectiveFromMs || b.version - a.version)[0] ?? null;
}

/** Amount a policy charges on a base amount: fixed + base × pct, then the min/max caps. */
export function applyPolicy(p: Pick<Policy, "fixedMinor" | "pct" | "minMinor" | "maxMinor">, baseMinor: number): number {
  let a = p.fixedMinor + Math.round((Math.max(0, baseMinor) * p.pct) / 100);
  if (p.minMinor != null) a = Math.max(a, p.minMinor);
  if (p.maxMinor != null) a = Math.min(a, p.maxMinor);
  return Math.max(0, a);
}

/** Maker-checker: may this admin activate this policy? */
export function approvalProblem(p: { status: PolicyStatus; createdBy?: string }, approverUid: string, makerChecker: boolean): string | null {
  if (p.status !== "PENDING_APPROVAL") return "Only a policy waiting for approval can be approved.";
  if (makerChecker && p.createdBy === approverUid) return "A second admin must approve this (maker-checker).";
  return null;
}

/* ------------------------------------------------------------------ operators and vehicles */

export const OPERATOR_KINDS = ["INDIVIDUAL", "COMPANY"] as const;
export type OperatorKind = (typeof OPERATOR_KINDS)[number];
export const OPERATOR_STATUSES = ["DRAFT", "PENDING", "UNDER_REVIEW", "VERIFIED", "REJECTED", "SUSPENDED"] as const;
export type OperatorStatus = (typeof OPERATOR_STATUSES)[number];
/** Documents an operator must upload before submitting (staff review them; an upload is never "verified" by itself). */
export const OPERATOR_DOCS: Record<OperatorKind, string[]> = { INDIVIDUAL: ["idFront", "idBack", "proofOfAddress"], COMPANY: ["idFront", "idBack", "registration", "proofOfAddress"] };

export const VEHICLE_STATUSES = ["DRAFT", "PENDING_REVIEW", "APPROVED", "REJECTED", "PAUSED", "MAINTENANCE", "SUSPENDED"] as const;
export type VehicleStatus = (typeof VEHICLE_STATUSES)[number];
export const FUELS = ["Petrol", "Diesel", "Hybrid", "Plug-in hybrid", "Electric", "Gas"] as const;
export const TRANSMISSIONS = ["Automatic", "Manual"] as const;
export const VEHICLE_DOCS = ["ownership", "insurance", "fitness"] as const;
/** Ownership basis: owns it, or is authorised by the owner to rent it out (authority letter required). */
export const OWNERSHIP = ["OWNER", "AUTHORISED"] as const;

export interface Rates { HOUR?: number; DAY?: number; WEEK?: number; MONTH?: number }
export function cleanRates(v: any): Rates | string {
  const out: Rates = {};
  for (const u of RENTAL_UNITS) {
    const x = v?.[u];
    if (x === undefined || x === null || x === "") continue;
    const n = Math.round(Number(x));
    if (!Number.isFinite(n) || n <= 0 || n > 1e10) return `Check the ${u.toLowerCase()} rate.`;
    out[u] = n;
  }
  return Object.keys(out).length ? out : "Set at least one rental rate (hourly, daily, weekly or monthly).";
}
/** Registration numbers compared without spaces or dashes, upper case. */
export const regKey = (cc: string, reg: string) => `${cc}_${String(reg).toUpperCase().replace(/[^A-Z0-9]/g, "")}`;

/**
 * Can this vehicle take new bookings? Approved and not paused or under maintenance, the operator verified, the
 * subscription ACTIVE (expired or unpaid → no new bookings; existing paid rentals are never affected), car hire on in the country.
 */
export function bookableProblem(v: { status?: string } | undefined, op: { status?: string } | undefined, sub: { status?: string; untilMs?: number | null } | undefined, countryOn: boolean, nowMs: number): string | null {
  if (!countryOn) return "Car hire isn't available in this country yet.";
  if (!v || v.status !== "APPROVED") return v?.status === "MAINTENANCE" ? "This vehicle is under maintenance." : "This vehicle isn't available for hire.";
  if ((v as any).complianceHold === true) return "This vehicle's insurance, fitness or road tax has expired.";
  if (!op || op.status !== "VERIFIED") return "This operator isn't verified.";
  if (!sub || sub.status !== "ACTIVE" || !sub.untilMs || sub.untilMs <= nowMs) return "This vehicle's listing subscription isn't active.";
  return null;
}

/* ------------------------------------------------------------------ subscriptions */

export const SUB_STATUSES = ["NONE", "PAYMENT_PENDING", "ACTIVE", "GRACE", "EXPIRED", "SUSPENDED"] as const;
export type SubStatus = (typeof SUB_STATUSES)[number];
/** Add calendar months in UTC, clamping to the month's last day (31 Jan + 1 month → 28/29 Feb). */
export function addMonths(ms: number, months: number): number {
  const d = new Date(ms), day = d.getUTCDate();
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, 1, d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  t.setUTCDate(Math.min(day, last));
  return t.getTime();
}
/** A paid period starts now, or at the current expiry when renewing early. */
export function subscriptionWindow(current: { untilMs?: number | null } | undefined, period: SubPeriod, nowMs: number, count = 1) {
  const startMs = current?.untilMs && current.untilMs > nowMs ? current.untilMs : nowMs;
  return { startMs, untilMs: addMonths(startMs, PERIOD_MONTHS[period] * Math.max(1, count)) };
}
/** How many periods can be paid at once (up to 3 years ahead). */
export const MAX_PERIODS: Record<SubPeriod, number> = { MONTHLY: 12, QUARTERLY: 12, ANNUAL: 3 };
/** Lifecycle at a point in time: ACTIVE → GRACE (graceDays after expiry, still no new bookings) → EXPIRED. */
export function subscriptionStatusAt(s: { status?: string; untilMs?: number | null }, graceDays: number, nowMs: number): SubStatus {
  if (s.status === "SUSPENDED" || s.status === "PAYMENT_PENDING" || s.status === "NONE") return s.status as SubStatus;
  if (!s.untilMs) return "NONE";
  if (nowMs < s.untilMs) return "ACTIVE";
  return nowMs < s.untilMs + graceDays * 86_400_000 ? "GRACE" : "EXPIRED";
}

/* ------------------------------------------------------------------ availability */

/** Local calendar day "YYYYMMDD" in the country's time zone (Zambia: Africa/Lusaka). */
export function dayKey(ms: number, timeZone = "Africa/Lusaka"): string {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
  return p.replace(/-/g, "");
}
/** Every local day a rental touches (start inclusive, end exclusive, at least one). Day-level locking: an hourly hire holds the day. */
export function daysBetween(startMs: number, endMs: number, timeZone = "Africa/Lusaka"): string[] {
  const out: string[] = [];
  for (let t = startMs; t < endMs; t += 3_600_000) { const k = dayKey(t, timeZone); if (out[out.length - 1] !== k) out.push(k); }
  const last = dayKey(endMs - 1, timeZone);
  if (out[out.length - 1] !== last) out.push(last);
  return out.length ? out : [dayKey(startMs, timeZone)];
}

/* ------------------------------------------------------------------ bookings */

export const BOOKING_STATES = ["PENDING_OPERATOR", "AVAILABILITY_CONFIRMED", "QUOTED", "AWAITING_PAYMENT", "PAYMENT_CONFIRMED", "AGREEMENT_PENDING",
  "READY_FOR_COLLECTION", "ACTIVE", "RETURN_OVERDUE", "RETURN_INSPECTION", "COMPLETED", "DISPUTED", "CANCELLED"] as const;
export type BookingState = (typeof BOOKING_STATES)[number];
export const BOOKING_LABEL: Record<BookingState, string> = {
  PENDING_OPERATOR: "Waiting for the operator to confirm", AVAILABILITY_CONFIRMED: "Available · quotation coming", QUOTED: "Quotation ready",
  AWAITING_PAYMENT: "Awaiting payment", PAYMENT_CONFIRMED: "Paid", AGREEMENT_PENDING: "Rental agreement pending", READY_FOR_COLLECTION: "Ready for collection",
  ACTIVE: "On hire", RETURN_OVERDUE: "Return overdue", RETURN_INSPECTION: "Return inspection", COMPLETED: "Completed", DISPUTED: "In dispute", CANCELLED: "Cancelled",
};
const NEXT: Record<BookingState, BookingState[]> = {
  PENDING_OPERATOR: ["AVAILABILITY_CONFIRMED", "QUOTED", "CANCELLED"],
  AVAILABILITY_CONFIRMED: ["QUOTED", "CANCELLED"],
  QUOTED: ["QUOTED", "AWAITING_PAYMENT", "CANCELLED"],
  AWAITING_PAYMENT: ["PAYMENT_CONFIRMED", "CANCELLED"],
  PAYMENT_CONFIRMED: ["AGREEMENT_PENDING", "DISPUTED", "CANCELLED"],
  AGREEMENT_PENDING: ["READY_FOR_COLLECTION", "DISPUTED", "CANCELLED"],
  READY_FOR_COLLECTION: ["ACTIVE", "DISPUTED", "CANCELLED"],
  ACTIVE: ["RETURN_OVERDUE", "RETURN_INSPECTION", "DISPUTED"],
  RETURN_OVERDUE: ["RETURN_INSPECTION", "DISPUTED"],
  RETURN_INSPECTION: ["COMPLETED", "DISPUTED"],
  COMPLETED: ["DISPUTED"], DISPUTED: ["COMPLETED", "CANCELLED"], CANCELLED: [],
};
export const canMove = (from: BookingState, to: BookingState) => NEXT[from]?.includes(to) ?? false;
/** States where the vehicle is held for the customer and the money (if paid) is protected: never auto-cancelled or released. */
export const PROTECTED: BookingState[] = ["PAYMENT_CONFIRMED", "AGREEMENT_PENDING", "READY_FOR_COLLECTION", "ACTIVE", "RETURN_OVERDUE", "RETURN_INSPECTION", "DISPUTED"];
/** States still holding days on the calendar. */
export const HOLDING: BookingState[] = ["PENDING_OPERATOR", "AVAILABILITY_CONFIRMED", "QUOTED", "AWAITING_PAYMENT", ...PROTECTED];

export interface HireConfig {
  /** Car hire on per country (default off). */
  countries: Record<string, boolean>;
  /** Hours the operator has to confirm availability (brief: 24). */
  confirmHours: number;
  /** Hours a quotation stays valid for the customer to accept. */
  quoteHours: number;
  /** Hours the customer has to pay once they accept (pay later), unless the operator sets a shorter time on the vehicle. */
  payHours: number;
  /** Subscription grace after expiry (no new bookings during grace). */
  graceDays: number;
  /** Longest single booking (days); longer leases are Phase 7 contracts. */
  maxDays: number;
  /** Earliest start (minutes from now) and furthest start (days ahead). */
  minLeadMin: number; maxAheadDays: number;
  /** Two admins for activating a commercial policy. */
  makerChecker: boolean;
  /** Hours the customer has to accept or dispute the return deductions before they're accepted automatically. */
  acceptHours: number;
  /** Minutes after the agreed return time before a hire counts as overdue and late charges apply. */
  returnGraceMin: number;
  /** Whether the platform booking fee is refunded when a paid booking is cancelled by the customer. */
  bookingFeeRefundable: boolean;
  /** Days location history is kept after a hire ends. */
  trackRetentionDays: number;
}
export const DEFAULT_HIRE: HireConfig = { countries: {}, confirmHours: 24, quoteHours: 48, payHours: 24, graceDays: 3, maxDays: 120, minLeadMin: 60, maxAheadDays: 180, makerChecker: true,
  acceptHours: 48, returnGraceMin: 60, bookingFeeRefundable: false, trackRetentionDays: 30 };
export function mergeHire(raw: any): HireConfig {
  const r = raw ?? {};
  const n = (x: unknown, lo: number, hi: number, d: number) => { const v = Number(x); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d; };
  const countries = Object.fromEntries(Object.entries(r.countries ?? {}).filter(([cc, v]) => /^[A-Z]{2}$/.test(cc) && typeof v === "boolean")) as Record<string, boolean>;
  return { countries, confirmHours: n(r.confirmHours, 1, 168, 24), quoteHours: n(r.quoteHours, 1, 336, 48), payHours: n(r.payHours, 1, 168, 24),
    graceDays: n(r.graceDays, 0, 60, 3), maxDays: n(r.maxDays, 1, 365, 120), minLeadMin: n(r.minLeadMin, 0, 10_080, 60), maxAheadDays: n(r.maxAheadDays, 1, 730, 180),
    makerChecker: r.makerChecker !== false, acceptHours: n(r.acceptHours, 1, 336, 48), returnGraceMin: n(r.returnGraceMin, 0, 1440, 60), bookingFeeRefundable: r.bookingFeeRefundable === true, trackRetentionDays: n(r.trackRetentionDays, 1, 365, 30) };
}

/** Validate a booking request's dates and choice. */
export function requestProblem(q: { startMs: number; endMs: number; unit: RentalUnit }, rates: Rates, c: HireConfig, nowMs: number): string | null {
  if (!Number.isFinite(q.startMs) || !Number.isFinite(q.endMs) || q.endMs <= q.startMs) return "Choose when the hire starts and ends.";
  if (q.startMs < nowMs + c.minLeadMin * 60_000) return `The hire must start at least ${c.minLeadMin} minutes from now.`;
  if (q.startMs > nowMs + c.maxAheadDays * 86_400_000) return `Bookings open up to ${c.maxAheadDays} days ahead.`;
  if (q.endMs - q.startMs > c.maxDays * 86_400_000) return `A single booking can be up to ${c.maxDays} days. For longer leases, contact the operator.`;
  if (!(RENTAL_UNITS as readonly string[]).includes(q.unit)) return "Choose hourly, daily, weekly or monthly.";
  if (!rates[q.unit]) return `This vehicle isn't offered ${q.unit === "HOUR" ? "by the hour" : q.unit.toLowerCase() + "ly"}.`;
  return null;
}
/** Units billed: duration ÷ unit length, rounded up (at least one). */
export const unitsFor = (startMs: number, endMs: number, unit: RentalUnit) => Math.max(1, Math.ceil((endMs - startMs) / UNIT_MS[unit]));

/** What an operator may add to a quotation (all checked server-side). */
export interface QuoteInput {
  chauffeurMinor?: number; outOfTownMinor?: number; deliveryMinor?: number; additionalDriverMinor?: number; discountMinor?: number;
  extras?: { label: string; amountMinor: number }[]; taxPct?: number; depositMinor?: number;
  mileageKmPerDay?: number | null; excessPerKmMinor?: number | null; lateReturnPerHourMinor?: number | null; note?: string;
}
export interface Quote {
  unit: RentalUnit; units: number; rateMinor: number; baseMinor: number;
  lines: { key: string; label: string; amountMinor: number }[]; discountMinor: number; subtotalMinor: number; taxPct: number; taxMinor: number;
  rentalTotalMinor: number; bookingFeeMinor: number; depositMinor: number; payableMinor: number;
  commissionPreviewMinor: number; operatorNetPreviewMinor: number;
  terms: { mileageKmPerDay: number | null; excessPerKmMinor: number | null; lateReturnPerHourMinor: number | null };
  bookingFeePolicy: { id: string; version: number } | null; commissionPolicy: { id: string; version: number } | null;
  note: string | null;
}
const amt = (x: unknown, max = 1e10) => { const n = Math.round(Number(x ?? 0)); return Number.isFinite(n) && n >= 0 && n <= max ? n : NaN; };

/**
 * Build the quotation on the server: operator's own rate × units + the operator's extras − discount, tax, then the
 * platform booking fee (policy, paid by the customer) and the refundable deposit (kept apart, never income). The
 * commission (policy, or none, on the price before tax; deducted from the operator on completion) is fixed here and recorded on completion.
 */
export function buildQuote(b: { startMs: number; endMs: number; unit: RentalUnit }, rates: Rates, input: QuoteInput,
  bookingFee: Policy | null, commission: Policy | null): Quote | string {
  const rate = rates[b.unit];
  if (!rate) return "This vehicle has no rate for that rental type.";
  const units = unitsFor(b.startMs, b.endMs, b.unit);
  const baseMinor = units * rate;
  const lines: Quote["lines"] = [];
  const add = (key: string, label: string, x: unknown) => { const n = amt(x); if (Number.isNaN(n)) return `Check the ${label.toLowerCase()}.`; if (n > 0) lines.push({ key, label, amountMinor: n }); return null; };
  for (const [k, l, v] of [["chauffeur", "Chauffeur", input.chauffeurMinor], ["out_of_town", "Out-of-town charge", input.outOfTownMinor],
    ["delivery", "Delivery & collection", input.deliveryMinor], ["additional_driver", "Additional driver", input.additionalDriverMinor]] as const) {
    const p = add(k, l, v); if (p) return p;
  }
  for (const e of (input.extras ?? []).slice(0, 10)) {
    const label = String(e?.label ?? "").trim().slice(0, 40);
    if (!label) return "Give each extra a name.";
    const p = add("extra", label, e?.amountMinor); if (p) return p;
  }
  const discountMinor = amt(input.discountMinor);
  if (Number.isNaN(discountMinor)) return "Check the discount.";
  const gross = baseMinor + lines.reduce((s, l) => s + l.amountMinor, 0);
  if (discountMinor > gross) return "The discount can't be more than the hire charges.";
  const subtotalMinor = gross - discountMinor;
  const taxPct = Number(input.taxPct ?? 0);
  if (!Number.isFinite(taxPct) || taxPct < 0 || taxPct > 50) return "Tax must be between 0% and 50%.";
  const taxMinor = Math.round((subtotalMinor * taxPct) / 100);
  const rentalTotalMinor = subtotalMinor + taxMinor;
  const depositMinor = amt(input.depositMinor);
  if (Number.isNaN(depositMinor)) return "Check the deposit.";
  const bookingFeeMinor = bookingFee ? applyPolicy(bookingFee, rentalTotalMinor) : 0;
  const commissionPreviewMinor = Math.min(subtotalMinor, applyPolicy(commission ?? { fixedMinor: 0, pct: DEFAULT_COMMISSION_PCT, minMinor: null, maxMinor: null }, subtotalMinor)); // before tax: the operator keeps the tax in full
  const opt = (x: unknown, max: number) => (x === null || x === undefined || x === "" ? null : (() => { const n = Math.round(Number(x)); return Number.isFinite(n) && n >= 0 && n <= max ? n : null; })());
  return { unit: b.unit, units, rateMinor: rate, baseMinor, lines, discountMinor, subtotalMinor, taxPct: Math.round(taxPct * 100) / 100, taxMinor, rentalTotalMinor,
    bookingFeeMinor, depositMinor, payableMinor: rentalTotalMinor + bookingFeeMinor + depositMinor, commissionPreviewMinor,
    operatorNetPreviewMinor: rentalTotalMinor - commissionPreviewMinor,
    terms: { mileageKmPerDay: opt(input.mileageKmPerDay, 10_000), excessPerKmMinor: opt(input.excessPerKmMinor, 1e8), lateReturnPerHourMinor: opt(input.lateReturnPerHourMinor, 1e9) },
    bookingFeePolicy: bookingFee ? { id: bookingFee.id, version: bookingFee.version } : null, commissionPolicy: commission ? { id: commission.id, version: commission.version } : null,
    note: input.note ? String(input.note).slice(0, 500) : null };
}

/* ------------------------------------------------------------------ Phase 2: rental operations */

/** Damage diagram: zones of the car and kinds of damage an inspection can mark. */
export const DAMAGE_ZONES = ["front_bumper", "bonnet", "windscreen", "roof", "rear_bumper", "boot", "rear_window", "left_front_door", "left_rear_door", "left_wing",
  "right_front_door", "right_rear_door", "right_wing", "left_mirror", "right_mirror", "wheels_tyres", "lights", "interior_seats", "dashboard", "boot_interior"] as const;
export const DAMAGE_TYPES = ["scratch", "dent", "crack", "chip", "missing", "stain", "tear", "other"] as const;
export const FUEL_LEVELS = [0, 1, 2, 3, 4, 5, 6, 7, 8] as const; // eighths of a tank (or of charge for an EV)
export const CHECKLIST = ["spare_wheel", "jack", "warning_triangles", "fire_extinguisher", "first_aid", "documents_in_car", "keys_count", "clean_interior", "lights_working", "ac_working"] as const;
export interface DamageMark { zone: string; type: string; note?: string | null; photo?: string | null }
export interface Inspection { odometerKm: number; fuel: number; marks: DamageMark[]; checklist: Record<string, boolean>; photos: string[]; note?: string | null }

export function cleanInspection(v: any, ownsPhoto: (p: string) => boolean): Inspection | string {
  const odometerKm = Math.round(Number(v?.odometerKm));
  if (!Number.isFinite(odometerKm) || odometerKm < 0 || odometerKm > 3_000_000) return "Enter the odometer reading.";
  const fuel = Math.round(Number(v?.fuel));
  if (!(FUEL_LEVELS as readonly number[]).includes(fuel)) return "Choose the fuel or charge level.";
  const photos = (Array.isArray(v?.photos) ? v.photos : []).slice(0, 16).map(String);
  if (photos.length < 4) return "Add at least 4 photos (front, back and both sides).";
  if (photos.some((p: string) => !ownsPhoto(p))) return "Invalid photo.";
  const marks: DamageMark[] = [];
  for (const m of (Array.isArray(v?.marks) ? v.marks : []).slice(0, 40)) {
    if (!(DAMAGE_ZONES as readonly string[]).includes(m?.zone) || !(DAMAGE_TYPES as readonly string[]).includes(m?.type)) return "Check the damage marks.";
    if (m.photo && !ownsPhoto(String(m.photo))) return "Invalid photo.";
    marks.push({ zone: m.zone, type: m.type, note: m.note ? String(m.note).slice(0, 200) : null, photo: m.photo ? String(m.photo) : null });
  }
  const checklist: Record<string, boolean> = {};
  for (const k of CHECKLIST) if (typeof v?.checklist?.[k] === "boolean") checklist[k] = v.checklist[k];
  return { odometerKm, fuel, marks, checklist, photos, note: v?.note ? String(v.note).slice(0, 500) : null };
}
/** Damage marked at return that wasn't there at pick-up (same zone and kind). */
export function newDamages(pre: Inspection, post: Inspection): DamageMark[] {
  const had = new Set(pre.marks.map((m) => `${m.zone}|${m.type}`));
  return post.marks.filter((m) => !had.has(`${m.zone}|${m.type}`));
}

/** Charges the return suggests from the agreed terms (the operator can lower them, never raise them above these plus damage). */
export function suggestedCharges(b: { startMs: number; endMs: number; terms: Quote["terms"]; ev?: { minReturnPct?: number | null; chargePerPctMinor?: number | null } | null }, pre: Inspection, post: Inspection, returnedMs: number, graceMin: number) {
  const out: { kind: string; label: string; amountMinor: number }[] = [];
  if (b.ev?.chargePerPctMinor) {
    const target = b.ev.minReturnPct != null ? b.ev.minReturnPct : Math.round((pre.fuel / 8) * 100);
    const short = target - Math.round((post.fuel / 8) * 100);
    if (short > 0) out.push({ kind: "fuel", label: `Battery below the agreed level (${short}%)`, amountMinor: short * b.ev.chargePerPctMinor });
  }
  const lateMs = returnedMs - b.endMs - graceMin * 60_000;
  if (lateMs > 0 && b.terms.lateReturnPerHourMinor) out.push({ kind: "late", label: `Late return (${Math.ceil(lateMs / 3_600_000)} h)`, amountMinor: Math.ceil(lateMs / 3_600_000) * b.terms.lateReturnPerHourMinor });
  if (b.terms.mileageKmPerDay && b.terms.excessPerKmMinor) {
    const days = Math.max(1, Math.ceil((b.endMs - b.startMs) / 86_400_000));
    const over = post.odometerKm - pre.odometerKm - days * b.terms.mileageKmPerDay;
    if (over > 0) out.push({ kind: "excess_km", label: `Extra distance (${over} km)`, amountMinor: over * b.terms.excessPerKmMinor });
  }
  return out;
}

export const DEDUCTION_KINDS = ["damage", "fuel", "late", "excess_km", "cleaning", "traffic_fine", "other"] as const;
export interface Deduction { kind: string; label: string; amountMinor: number; evidence?: string[] }
export function cleanDeductions(v: any, depositMinor: number): Deduction[] | string {
  const out: Deduction[] = [];
  for (const d of (Array.isArray(v) ? v : []).slice(0, 20)) {
    if (!(DEDUCTION_KINDS as readonly string[]).includes(d?.kind)) return "Check the deductions.";
    const amountMinor = Math.round(Number(d?.amountMinor));
    if (!Number.isFinite(amountMinor) || amountMinor <= 0) return "Each deduction needs an amount.";
    out.push({ kind: d.kind, label: String(d.label ?? d.kind).slice(0, 80), amountMinor, evidence: (d.evidence ?? []).slice(0, 6).map(String) });
  }
  if (out.reduce((s, d) => s + d.amountMinor, 0) > depositMinor) return "Deductions can't be more than the deposit. Anything above it is handled as a claim with support.";
  return out;
}

/**
 * Final settlement of a completed hire. Hire charges go to the operator less the commission; the booking fee and
 * commission are platform revenue; deductions (≤ deposit) go to the operator; the rest of the deposit is refunded.
 */
export function settlement(q: Pick<Quote, "rentalTotalMinor" | "bookingFeeMinor" | "depositMinor" | "commissionPreviewMinor">, deductionsMinor: number) {
  const ded = Math.max(0, Math.min(deductionsMinor, q.depositMinor));
  const commissionMinor = Math.min(q.commissionPreviewMinor, q.rentalTotalMinor);
  const operatorMinor = q.rentalTotalMinor - commissionMinor + ded;
  const refundMinor = q.depositMinor - ded;
  return { commissionMinor, bookingFeeMinor: q.bookingFeeMinor, deductionsMinor: ded, operatorMinor, refundMinor,
    check: operatorMinor + refundMinor + commissionMinor + q.bookingFeeMinor === q.rentalTotalMinor + q.bookingFeeMinor + q.depositMinor };
}

/**
 * Refund when a paid booking is cancelled before pick-up. By the customer: everything except the cancellation fee
 * (policy, on the hire charges) and, unless configured refundable, the booking fee; the operator keeps the fee. By
 * the operator (or SeloNaChipa): everything.
 */
export function cancellationRefund(q: Pick<Quote, "rentalTotalMinor" | "bookingFeeMinor" | "depositMinor" | "payableMinor">, by: "customer" | "operator" | "platform",
  cancellationFee: Pick<Policy, "fixedMinor" | "pct" | "minMinor" | "maxMinor"> | null, bookingFeeRefundable: boolean) {
  if (by !== "customer") return { refundMinor: q.payableMinor, operatorFeeMinor: 0, platformKeepsMinor: 0 };
  const fee = cancellationFee ? Math.min(q.rentalTotalMinor, applyPolicy(cancellationFee, q.rentalTotalMinor)) : 0;
  const keep = bookingFeeRefundable ? 0 : q.bookingFeeMinor;
  return { refundMinor: q.payableMinor - fee - keep, operatorFeeMinor: fee, platformKeepsMinor: keep };
}

/** The standard rental agreement (draft for legal review). Returns plain-text sections used for the PDF and the app. */
export function agreementSections(a: {
  rentalId: string; operatorName: string; customerName: string; driverName: string | null; licenceNo: string | null; vehicle: string; registration: string;
  startText: string; endText: string; chauffeur: boolean; currency: string; quote: Quote; clauses: string[]; money: (m: number) => string;
}): { title: string; body: string[] }[] {
  const q = a.quote, t = q.terms, m = a.money;
  return [
    { title: "Parties", body: [`Owner/operator: ${a.operatorName}`, `Hirer: ${a.customerName}`, a.chauffeur ? "Driven by the operator's driver (chauffeur hire)." : `Authorised driver: ${a.driverName ?? "—"} (licence ${a.licenceNo ?? "—"})`] },
    { title: "Vehicle and period", body: [`Vehicle: ${a.vehicle} (${a.registration})`, `From: ${a.startText}`, `To: ${a.endText}`, `Booking reference: ${a.rentalId}`] },
    { title: "Charges", body: [`Hire charges: ${m(q.rentalTotalMinor)} (incl. tax ${m(q.taxMinor)})`, `SeloNaChipa booking fee: ${m(q.bookingFeeMinor)}`,
      `Refundable security deposit: ${m(q.depositMinor)}`, `Total paid through SeloNaChipa: ${m(q.payableMinor)}`] },
    { title: "Use of the vehicle", body: [
      t.mileageKmPerDay ? `Included distance: ${t.mileageKmPerDay} km per day${t.excessPerKmMinor ? `; extra distance ${m(t.excessPerKmMinor)} per km` : ""}.` : "No distance limit agreed.",
      t.lateReturnPerHourMinor ? `Late return: ${m(t.lateReturnPerHourMinor)} per hour after the grace period.` : "Late return charges: none agreed.",
      "The vehicle must be returned with the same fuel or charge level as at pick-up, unless agreed otherwise.",
      "Only the authorised driver may drive. No sub-letting, racing, towing, off-road use or carrying goods for hire unless agreed in writing.",
      "The hirer must obey traffic laws and is responsible for fines incurred during the hire period."] },
    { title: "Condition, damage and deposit", body: [
      "The vehicle's condition is recorded at pick-up and return in the SeloNaChipa inspection reports, which both parties confirm in the app.",
      "Deductions from the deposit are limited to new damage, fuel, late return, extra distance, cleaning and fines, each shown with evidence. The hirer may dispute them in the app; SeloNaChipa reviews disputes.",
      "The balance of the deposit is refunded to the hirer's mobile money wallet after the hire is complete."] },
    { title: "Accidents, breakdown and theft", body: ["Report any accident, breakdown or theft to the operator and SeloNaChipa immediately and to the police where required.",
      "Insurance cover is the operator's insurance as stated on the vehicle documents; any excess or exclusions are as stated by the insurer."] },
    { title: "Cancellation", body: ["Cancellations before pick-up follow the cancellation terms shown in the app at the time of booking."] },
    ...(a.clauses.length ? [{ title: "Operator's additional terms (approved by SeloNaChipa)", body: a.clauses }] : []),
    { title: "Signatures", body: ["Both parties sign electronically in the SeloNaChipa app. Each signature records the signer's name, account, time and the fingerprint of this document.",
      "DRAFT FOR LEGAL REVIEW: this standard agreement has not yet been reviewed by a lawyer."] },
  ];
}

/* ------------------------------------------------------------------ Phase 3: renter-phone tracking */

export const TRACK_CONSENT_VERSION = "2027-01-v1";
export type TrackStatus = "NOT_CONSENTED" | "LIVE" | "DELAYED" | "OFFLINE" | "PERMISSION_REVOKED" | "STOPPED";
export const TRACK_LABEL: Record<TrackStatus, string> = { NOT_CONSENTED: "Tracking not agreed", LIVE: "Live", DELAYED: "Delayed", OFFLINE: "Phone offline",
  PERMISSION_REVOKED: "Location permission revoked", STOPPED: "Tracking stopped (hire not active)" };
/**
 * Honest status from the last point the phone sent: live under 5 minutes, delayed under 30, then offline. A phone can
 * stop sending for many reasons (switched off, no data, battery saver, permission), so "offline" is never presented
 * as the car's location being known.
 */
export function trackStatus(t: { consent?: boolean; revoked?: boolean; lastTs?: number | null }, active: boolean, nowMs: number): TrackStatus {
  if (!active) return "STOPPED";
  if (t.revoked) return "PERMISSION_REVOKED";
  if (!t.consent) return "NOT_CONSENTED";
  if (!t.lastTs) return "OFFLINE";
  const age = nowMs - t.lastTs;
  return age < 5 * 60_000 ? "LIVE" : age < 30 * 60_000 ? "DELAYED" : "OFFLINE";
}
export interface TrackPoint { lat: number; lng: number; ts: number; acc: number | null; speed: number | null; battery: number | null }
/** Validate an uploaded batch (offline buffer): real coordinates, timestamps within the hire and not in the future, sorted, de-duplicated. */
export function cleanPoints(raw: unknown, startMs: number, nowMs: number, max = 500): TrackPoint[] {
  const seen = new Set<number>();
  const out: TrackPoint[] = [];
  for (const p of (Array.isArray(raw) ? raw : []).slice(0, max) as any[]) {
    const lat = Number(p?.lat), lng = Number(p?.lng), ts = Math.round(Number(p?.ts));
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) continue;
    if (!Number.isFinite(ts) || ts > nowMs + 120_000 || ts < startMs - 12 * 3_600_000 || seen.has(ts)) continue;
    seen.add(ts);
    const num = (x: unknown, lo: number, hi: number) => { const n = Number(x); return Number.isFinite(n) && n >= lo && n <= hi ? Math.round(n * 10) / 10 : null; };
    out.push({ lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6, ts, acc: num(p.acc, 0, 10_000), speed: num(p.speed, 0, 120), battery: num(p.battery, 0, 100) });
  }
  return out.sort((a, b) => a.ts - b.ts);
}
export function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const R = 6371, dLat = (b.lat - a.lat) * Math.PI / 180, dLng = (b.lng - a.lng) * Math.PI / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
export interface Geofence { lat: number; lng: number; radiusKm: number }
export function cleanGeofence(v: any): Geofence | null | string {
  if (v === null || v === undefined || v === "") return null;
  const lat = Number(v.lat), lng = Number(v.lng), radiusKm = Number(v.radiusKm);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return "Choose the centre of the allowed area.";
  if (!Number.isFinite(radiusKm) || radiusKm < 1 || radiusKm > 2000) return "The allowed area must be 1 to 2,000 km across from its centre.";
  return { lat, lng, radiusKm: Math.round(radiusKm) };
}
export const outside = (g: Geofence | null | undefined, p: { lat: number; lng: number }) => !!g && distanceKm(g, p) > g.radiusKm;

/* ------------------------------------------------------------------ Phase 4: fleet management */

export const COMPLIANCE_KEYS = ["insurance", "fitness", "roadTax"] as const;
export const COMPLIANCE_LABEL: Record<string, string> = { insurance: "Insurance", fitness: "Fitness certificate", roadTax: "Road tax" };
/** Expired insurance, fitness or road tax puts the vehicle on hold for new bookings; reminders 30, 7 and 1 days before. */
export function complianceState(c: Partial<Record<(typeof COMPLIANCE_KEYS)[number], number | null>> | undefined, nowMs: number) {
  const expired: string[] = [], dueSoon: { key: string; days: number }[] = [];
  for (const k of COMPLIANCE_KEYS) {
    const t = c?.[k]; if (!t) continue;
    if (t <= nowMs) expired.push(k);
    else { const days = Math.ceil((t - nowMs) / 86_400_000); if (days <= 30) dueSoon.push({ key: k, days }); }
  }
  return { hold: expired.length > 0, expired, dueSoon };
}
export const REMINDER_DAYS = [30, 7, 1];
/** The reminder level (30, 7 or 1 days) an expiry date is within, or null once expired. Each level is sent once (deduplicated by the caller). */
export const reminderDue = (expiryMs: number, nowMs: number) => { const d = Math.ceil((expiryMs - nowMs) / 86_400_000); return d <= 0 ? null : [1, 7, 30].find((x) => d <= x) ?? null; };

export const MAINTENANCE_KINDS = ["service", "repair", "tyres", "brakes", "battery", "bodywork", "inspection", "cleaning", "ev_battery_check", "other"] as const;
export const MAINTENANCE_STATUSES = ["SCHEDULED", "IN_PROGRESS", "DONE", "CANCELLED"] as const;

/** Staff roles in an operator's business and what each may do. */
export const STAFF_ROLES = ["manager", "agent", "inspector", "finance"] as const;
export type StaffRole = (typeof STAFF_ROLES)[number] | "owner";
export type StaffPerm = "requests" | "inspections" | "fleet" | "finance" | "sign" | "staff";
const ROLE_PERMS: Record<StaffRole, StaffPerm[]> = { owner: ["requests", "inspections", "fleet", "finance", "sign", "staff"], manager: ["requests", "inspections", "fleet", "finance", "sign"],
  agent: ["requests"], inspector: ["inspections"], finance: ["finance"] };
export const can = (role: StaffRole, p: StaffPerm) => ROLE_PERMS[role]?.includes(p) ?? false;

/**
 * Fleet management (car hire operations) opens only once the "Rent out your cars" application is approved: the user's own
 * operator profile is VERIFIED, or they are active staff of a VERIFIED operator. Otherwise the app shows the application status.
 */
export function fleetAccess(own: { status?: string } | null | undefined, staff: { active?: boolean; role?: string; operatorStatus?: string } | null | undefined):
  { fleet: boolean; role: StaffRole | null; status: string } {
  if (own?.status === "VERIFIED") return { fleet: true, role: "owner", status: "VERIFIED" };
  if (staff?.active === true && staff.operatorStatus === "VERIFIED" && (STAFF_ROLES as readonly string[]).includes(staff.role ?? ""))
    return { fleet: true, role: staff.role as StaffRole, status: "VERIFIED" };
  return { fleet: false, role: null, status: own?.status ?? "NONE" };
}
export const FLEET_LOCKED = "Fleet management opens once your Rent out your cars application is approved.";

/** Per-vehicle profitability over a window: what the operator earned, what the car cost, and how much it was booked. */
export function profitRow(v: { earnedMinor: number; maintenanceMinor: number; subscriptionMinor: number; bookedDays: number }, windowDays: number) {
  const profitMinor = v.earnedMinor - v.maintenanceMinor - v.subscriptionMinor;
  return { ...v, profitMinor, utilisationPct: Math.round(Math.min(100, (v.bookedDays / Math.max(1, windowDays)) * 100)) };
}

/** Owner/operator management agreement: the owner's share of what the operator earns from a hire. */
export function ownerSplit(operatorMinor: number, ownerPct: number | null | undefined) {
  if (!ownerPct || ownerPct <= 0) return { ownerMinor: 0, operatorMinor };
  const ownerMinor = Math.round((operatorMinor * Math.min(95, ownerPct)) / 100);
  return { ownerMinor, operatorMinor: operatorMinor - ownerMinor };
}
