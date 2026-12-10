/**
 * Territory Partner Acquisition — pure rules for the Growth Network's partner-referral earning category (no database).
 * Unit-tested in test/tpReferral.test.ts.
 *
 * What this is: a single-level introducer commission. An existing buyer, seller, agent or rider who introduces a new
 * Territory Partner earns a share of the platform fee revenue SeloNaChipa actually collects from that partner during an
 * earning window. It is separate from the Growth Network's marketplace rewards (which are closed-loop credits on
 * transactions and never pay on subscription fees): its own config, ledger rows, statuses and payouts.
 *
 * What earns: only cleared franchise subscription payments (net of tax, refunds, reversals and chargebacks) for the
 * subscription the referred partner was acquired on, and its renewals, inside the window, up to the cap. Never
 * registrations, approvals, activations, partner sales, deliveries, rider earnings, escrow, deposits or float.
 */

export type TpCategory = "BUYER" | "SELLER" | "AGENT" | "RIDER";
export const TP_CATEGORIES: TpCategory[] = ["BUYER", "SELLER", "AGENT", "RIDER"];

/** Fee kinds on franchise invoices. Only the configured ones earn; deposits and float never can. */
export type FeeKind = "initial" | "renewal" | "territory_access" | "service_fee" | "deposit" | "float";
export const FEE_KINDS: FeeKind[] = ["initial", "renewal", "territory_access", "service_fee", "deposit", "float"];
export const NEVER_ELIGIBLE: FeeKind[] = ["deposit", "float"];

export interface TpConfig {
  enabled: boolean;                      // the whole programme (attribution is still recorded while off, nothing accrues)
  version: number;
  ratePct: number;                       // commission on eligible net fee revenue
  windowMonths: number;                  // from the first eligible payment after activation
  capByCurrency: Record<string, number>; // lifetime cap per referred partner, minor units, per currency (no cap set = no commission in that currency)
  holdDays: number;                      // after clearance, before payable
  eligibleFeeKinds: FeeKind[];
  minRetentionPct: number;               // the platform keeps at least this share of eligible net revenue across all incentives
  categories: Record<TpCategory, boolean>;
  requireKyc: boolean;                   // referrer must have completed identity verification (riders/sellers/agents always have; buyers when required)
  requireTerms: boolean;                 // referrer must accept the Territory Partner referral terms
  termsVersion: string;
  manualReviewAboveMinor: number;        // single commissions above this go to the review queue
  minPayoutMinor: Record<string, number>;
  withholdingTaxPct: number;             // deducted at payout where a country requires it (0 until finance confirms)
  countries: Record<string, { enabled: boolean; ratePct?: number }>; // per-country override; a country not listed follows the default
  allowExtraAcquisition: boolean;        // a second subscription of the same partner can earn only if an admin approves that acquisition
  compliance: { legalApproved: boolean; financeApproved: boolean; complianceApproved: boolean; note: string; approvedBy: string | null; approvedAtMs: number | null };
}

export const TP_DEFAULTS: TpConfig = {
  enabled: false, // off until legal, finance and compliance sign-off is recorded
  version: 1,
  ratePct: 10,
  windowMonths: 12,
  capByCurrency: { ZMW: 1_000_000 }, // K10,000
  holdDays: 30,
  eligibleFeeKinds: ["initial", "renewal", "territory_access", "service_fee"],
  minRetentionPct: 80,
  categories: { BUYER: true, SELLER: true, AGENT: true, RIDER: true },
  requireKyc: false,
  requireTerms: true,
  termsVersion: "2026-12-tp-v1",
  manualReviewAboveMinor: 500_000, // K5,000
  minPayoutMinor: { ZMW: 5_000 },  // K50
  withholdingTaxPct: 0,
  countries: {},
  allowExtraAcquisition: false,
  compliance: { legalApproved: false, financeApproved: false, complianceApproved: false, note: "", approvedBy: null, approvedAtMs: null },
};

const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);
export function tpWithDefaults(stored: unknown): TpConfig {
  const s = isObj(stored) ? stored : {};
  return {
    ...TP_DEFAULTS, ...s,
    capByCurrency: isObj(s.capByCurrency) ? s.capByCurrency : TP_DEFAULTS.capByCurrency,
    minPayoutMinor: isObj(s.minPayoutMinor) ? s.minPayoutMinor : TP_DEFAULTS.minPayoutMinor,
    categories: { ...TP_DEFAULTS.categories, ...(isObj(s.categories) ? s.categories : {}) },
    countries: isObj(s.countries) ? s.countries : {},
    eligibleFeeKinds: Array.isArray(s.eligibleFeeKinds) ? s.eligibleFeeKinds : TP_DEFAULTS.eligibleFeeKinds,
    compliance: { ...TP_DEFAULTS.compliance, ...(isObj(s.compliance) ? s.compliance : {}) },
  } as TpConfig;
}

/** Problems with a proposed configuration (empty = acceptable). */
export function tpConfigProblems(c: TpConfig): string[] {
  const p: string[] = [];
  const maxRate = 100 - c.minRetentionPct;
  if (!(c.minRetentionPct >= 50 && c.minRetentionPct <= 100)) p.push("Minimum platform retention must be between 50% and 100%.");
  if (!(c.ratePct >= 0 && c.ratePct <= maxRate)) p.push(`The commission rate must be between 0% and ${maxRate}% (the platform keeps at least ${c.minRetentionPct}%).`);
  for (const [cc, o] of Object.entries(c.countries ?? {})) {
    if (!/^[A-Z]{2}$/.test(cc)) p.push(`Unknown country code ${cc}.`);
    if (o?.ratePct != null && !(o.ratePct >= 0 && o.ratePct <= maxRate)) p.push(`${cc}: the rate must be between 0% and ${maxRate}%.`);
  }
  if (!(Number.isInteger(c.windowMonths) && c.windowMonths >= 1 && c.windowMonths <= 60)) p.push("The earning window must be 1–60 months.");
  if (!(Number.isInteger(c.holdDays) && c.holdDays >= 0 && c.holdDays <= 180)) p.push("The holding period must be 0–180 days.");
  for (const [cur, v] of Object.entries(c.capByCurrency ?? {})) {
    if (!/^[A-Z]{3}$/.test(cur)) p.push(`Unknown currency ${cur}.`);
    if (!(Number.isInteger(v) && v > 0)) p.push(`${cur}: set a positive commission cap (an unlimited cap isn't allowed).`);
  }
  if (!Object.keys(c.capByCurrency ?? {}).length) p.push("Set a commission cap for at least one currency.");
  for (const [cur, v] of Object.entries(c.minPayoutMinor ?? {})) if (!(Number.isInteger(v) && v >= 0)) p.push(`${cur}: the minimum payout can't be negative.`);
  if (!Array.isArray(c.eligibleFeeKinds) || c.eligibleFeeKinds.some((k) => !FEE_KINDS.includes(k))) p.push("Unknown fee kind.");
  if (c.eligibleFeeKinds?.some((k) => NEVER_ELIGIBLE.includes(k))) p.push("Deposits and operational float are never commission-eligible.");
  if (!(c.manualReviewAboveMinor >= 0)) p.push("The manual review threshold can't be negative.");
  if (!(c.withholdingTaxPct >= 0 && c.withholdingTaxPct <= 40)) p.push("Withholding tax must be 0–40%.");
  if (!TP_CATEGORIES.some((k) => c.categories?.[k])) p.push("At least one referrer category must be allowed.");
  if (c.enabled) {
    const cp = c.compliance ?? TP_DEFAULTS.compliance;
    const missing = [!cp.legalApproved && "legal", !cp.financeApproved && "finance", !cp.complianceApproved && "compliance"].filter(Boolean);
    if (missing.length) p.push(`Record the ${missing.join(", ")} sign-off before switching the programme on.`);
  }
  return p;
}

/** Rate that applies in a country (a disabled country earns nothing). */
export function rateFor(c: TpConfig, countryCode: string): number {
  const o = c.countries?.[countryCode];
  if (o && o.enabled === false) return 0;
  return o?.ratePct ?? c.ratePct;
}

/** Referrer category from the account (agents are a category of their own here). */
export function tpCategoryOf(u: Record<string, any> | undefined): TpCategory {
  const r = String(u?.role ?? "BUYER").toUpperCase();
  return (TP_CATEGORIES as string[]).includes(r) ? (r as TpCategory) : "BUYER";
}

/* ------------------------------------------------------------ eligibility */

export interface ReferrerFacts {
  uid: string; exists: boolean; status?: string | null; role?: string | null; kycVerified?: boolean; termsVersion?: string | null;
  growthDisqualified?: boolean; linkDisabled?: boolean; risk?: string | null;
}
/** Why a referrer can't earn right now (null = eligible). Payout destination is checked at payout, not here. */
export function referrerProblem(f: ReferrerFacts, c: TpConfig): string | null {
  if (!f.exists) return "referrer_unknown";
  const st = String(f.status ?? "ACTIVE").toUpperCase();
  if (["SUSPENDED", "BANNED", "DEACTIVATED", "CLOSED", "RESTRICTED"].includes(st)) return "referrer_suspended";
  if (f.growthDisqualified) return "referrer_disqualified";
  if (f.linkDisabled) return "referrer_link_disabled";
  if (["suspicious", "under_investigation"].includes(String(f.risk ?? ""))) return "referrer_under_review";
  if (!c.categories[tpCategoryOf({ role: f.role })]) return "category_disabled";
  if (c.requireKyc && !f.kycVerified) return "referrer_kyc_missing";
  if (c.requireTerms && f.termsVersion !== c.termsVersion) return "referrer_terms_missing";
  return null;
}

export interface PartyIdentity { uid: string; msisdn?: string | null; nationalId?: string | null; payoutMsisdn?: string | null; deviceHashes?: string[]; ipHashes?: string[] }
/**
 * Self-referral and relationship signals between a referrer and the partner applicant. "block" = the same person or an
 * owner/member of the partner (never earns); "review" = a strong signal that needs a human (withheld until cleared);
 * "watch" = a weak signal (shared device or network) recorded only.
 */
export function relationshipSignals(ref: PartyIdentity, partner: PartyIdentity & { orgMemberUids?: string[] }): { level: "none" | "watch" | "review" | "block"; reasons: string[] } {
  const reasons: string[] = [];
  let level: "none" | "watch" | "review" | "block" = "none";
  const up = (l: typeof level, why: string) => { reasons.push(why); const r = { none: 0, watch: 1, review: 2, block: 3 }; if (r[l] > r[level]) level = l; };
  const norm = (v?: string | null) => String(v ?? "").replace(/[^0-9A-Za-z]/g, "").toUpperCase();
  if (ref.uid === partner.uid) up("block", "same_account");
  if ((partner.orgMemberUids ?? []).includes(ref.uid)) up("block", "member_of_partner");
  if (ref.msisdn && norm(ref.msisdn) === norm(partner.msisdn)) up("block", "same_phone");
  if (ref.nationalId && norm(ref.nationalId) && norm(ref.nationalId) === norm(partner.nationalId)) up("block", "same_national_id");
  const refWallet = norm(ref.payoutMsisdn ?? ref.msisdn);
  if (refWallet && [partner.payoutMsisdn, partner.msisdn].some((w) => norm(w) === refWallet)) up("review", "shared_payment_wallet");
  if ((ref.deviceHashes ?? []).some((h) => (partner.deviceHashes ?? []).includes(h))) up("watch", "shared_device");
  if ((ref.ipHashes ?? []).some((h) => (partner.ipHashes ?? []).includes(h))) up("watch", "shared_network");
  return { level, reasons };
}

/* ------------------------------------------------------------ commission */

export interface PaymentInput {
  amountMinor: number;          // cleared amount received (gross, incl. tax)
  netMinor: number;             // net of statutory tax (the platform's fee revenue)
  currency: string;
  paidAtMs: number;
  feeKind: FeeKind;             // initial / renewal / …
  nonFeeMinor?: number;         // deposit, float or pass-through inside the payment — removed before calculating
  otherIncentivesMinor?: number;// incentives already paid out of this same payment (stacking guard)
}
export interface Accrued { earnedMinor: number; windowStartMs: number | null } // what this referral has earned so far (net of reversals), in this currency
export interface CommissionResult { eligibleNetMinor: number; rateBps: number; rawMinor: number; amountMinor: number; status: "PENDING" | "HELD_REVIEW" | "EXPIRED" | "NOT_ELIGIBLE";
  reason: string | null; capped: boolean; marginLimited: boolean; windowStartMs: number | null; windowEndMs: number | null; payableAtMs: number | null }

const MONTH_MS = (n: number, fromMs: number) => { const d = new Date(fromMs); d.setUTCMonth(d.getUTCMonth() + n); return d.getTime(); };

/** Eligible net fee revenue of one cleared payment: net of tax, without deposits/float/pass-through, never below zero. */
export const eligibleNet = (p: Pick<PaymentInput, "netMinor" | "nonFeeMinor">) => Math.max(0, Math.round(p.netMinor) - Math.max(0, Math.round(p.nonFeeMinor ?? 0)));

/**
 * Commission on one cleared payment. Reproducible from its inputs: the same payment, config version and accrued total
 * always give the same result.
 */
export function commissionFor(p: PaymentInput, acc: Accrued, c: TpConfig, countryCode: string, opts: { manualReview?: boolean } = {}): CommissionResult {
  const base = { rateBps: 0, rawMinor: 0, amountMinor: 0, capped: false, marginLimited: false, payableAtMs: null as number | null };
  const eligible = eligibleNet(p);
  const windowStartMs = acc.windowStartMs ?? p.paidAtMs;
  const windowEndMs = MONTH_MS(c.windowMonths, windowStartMs);
  const out = (status: CommissionResult["status"], reason: string | null, more: Partial<CommissionResult> = {}): CommissionResult =>
    ({ ...base, eligibleNetMinor: eligible, status, reason, windowStartMs, windowEndMs, ...more });
  if (!c.eligibleFeeKinds.includes(p.feeKind) || NEVER_ELIGIBLE.includes(p.feeKind)) return out("NOT_ELIGIBLE", "fee_kind_not_eligible");
  if (p.paidAtMs < windowStartMs) return out("NOT_ELIGIBLE", "before_window");
  if (p.paidAtMs >= windowEndMs) return out("EXPIRED", "window_expired");
  const rate = rateFor(c, countryCode);
  if (!(rate > 0)) return out("NOT_ELIGIBLE", "country_disabled");
  const cap = Number(c.capByCurrency?.[p.currency] ?? 0);
  if (!(cap > 0)) return out("NOT_ELIGIBLE", "no_cap_for_currency");
  if (eligible <= 0) return out("NOT_ELIGIBLE", "no_eligible_revenue");
  const raw = Math.floor((eligible * rate) / 100);
  let amount = raw, capped = false, marginLimited = false;
  const room = Math.max(0, cap - Math.max(0, acc.earnedMinor));
  if (amount > room) { amount = room; capped = true; }
  const marginRoom = Math.max(0, Math.floor((eligible * (100 - c.minRetentionPct)) / 100) - Math.max(0, Math.round(p.otherIncentivesMinor ?? 0)));
  if (amount > marginRoom) { amount = marginRoom; marginLimited = true; }
  if (amount <= 0) return out("NOT_ELIGIBLE", capped ? "cap_reached" : "margin_protection", { rateBps: Math.round(rate * 100), rawMinor: raw, capped, marginLimited });
  const review = opts.manualReview || amount > c.manualReviewAboveMinor;
  return out(review ? "HELD_REVIEW" : "PENDING", review ? (opts.manualReview ? "risk_review" : "large_amount") : null,
    { rateBps: Math.round(rate * 100), rawMinor: raw, amountMinor: amount, capped, marginLimited, payableAtMs: p.paidAtMs + c.holdDays * 86_400_000 });
}

/**
 * A refund/chargeback of part of a payment: reverse the commission in the same proportion, never more than what is
 * still unreversed. Returns the amount to reverse now.
 */
export function reversalFor(commissionMinor: number, alreadyReversedMinor: number, paymentNetMinor: number, refundedNetMinor: number, totalRefundedNetBeforeMinor = 0): number {
  if (commissionMinor <= 0 || paymentNetMinor <= 0 || refundedNetMinor <= 0) return 0;
  const totalRefunded = Math.min(paymentNetMinor, totalRefundedNetBeforeMinor + refundedNetMinor);
  const shouldBeReversed = Math.round((commissionMinor * totalRefunded) / paymentNetMinor);
  return Math.max(0, Math.min(commissionMinor - alreadyReversedMinor, shouldBeReversed - alreadyReversedMinor));
}

/* ------------------------------------------------------------ lifecycle */

export type TpCommissionStatus = "PENDING" | "HELD_REVIEW" | "APPROVED" | "PAYABLE" | "REQUESTED" | "PAID" | "WITHHELD" | "DISPUTED" | "REVERSED" | "PARTIALLY_REVERSED" | "EXPIRED" | "NOT_ELIGIBLE";
/** Allowed admin transitions. */
export const TP_TRANSITIONS: Record<string, TpCommissionStatus[]> = {
  approve: ["HELD_REVIEW", "WITHHELD", "DISPUTED"],
  withhold: ["PENDING", "HELD_REVIEW", "APPROVED", "PAYABLE", "DISPUTED"],
  dispute: ["PENDING", "HELD_REVIEW", "APPROVED", "PAYABLE", "WITHHELD"],
  reverse: ["PENDING", "HELD_REVIEW", "APPROVED", "PAYABLE", "WITHHELD", "DISPUTED", "PARTIALLY_REVERSED", "PAID"],
};

/** Referral funnel stage from the partner's application/org/subscription (registration alone never earns). */
export type TpStage = "REGISTERED" | "ONBOARDING" | "UNDER_REVIEW" | "APPROVED" | "ACTIVATED" | "PAYING" | "REJECTED" | "WITHDRAWN" | "SUSPENDED";
export function stageOf(app: { status?: string } | null, org: { status?: string } | null, paidMinor: number): TpStage {
  const s = String(app?.status ?? "");
  if (org?.status === "suspended" || org?.status === "terminated") return "SUSPENDED";
  if (s === "REJECTED") return "REJECTED";
  if (s === "WITHDRAWN" || s === "EXPIRED") return "WITHDRAWN";
  if (paidMinor > 0 && (s === "ACTIVATED" || org?.status === "active")) return "PAYING";
  if (s === "ACTIVATED" || org?.status === "active") return "ACTIVATED";
  if (["APPROVED_IN_PRINCIPLE", "AGREEMENT_ACCEPTED"].includes(s)) return "APPROVED";
  if (["UNDER_REVIEW", "INFO_REQUESTED"].includes(s)) return "UNDER_REVIEW";
  if (s === "SUBMITTED") return "ONBOARDING";
  return "REGISTERED";
}

/* ------------------------------------------------------------ analytics */

export function businessMetrics(t: { feeRevenueMinor: number; commissionsPaidMinor: number; commissionsAccruedMinor: number; payingPartners: number; otherIncentivesMinor?: number }) {
  return {
    referralAcquisitionCostMinor: t.payingPartners > 0 ? Math.round(t.commissionsPaidMinor / t.payingPartners) : null,
    referralRevenueMultiple: t.commissionsPaidMinor > 0 ? Math.round((t.feeRevenueMinor / t.commissionsPaidMinor) * 100) / 100 : null,
    netReferralContributionMinor: t.feeRevenueMinor - t.commissionsAccruedMinor - (t.otherIncentivesMinor ?? 0),
    commissionToRevenuePct: t.feeRevenueMinor > 0 ? Math.round((t.commissionsAccruedMinor / t.feeRevenueMinor) * 10_000) / 100 : null,
  };
}

/** Plain-language help for statuses and reasons (shown to referrers; never includes partner KYC or financial detail). */
export const TP_STATUS_HELP: Record<string, string> = {
  PENDING: "Earned from a cleared partner payment. Payable after the holding period if there's no refund or dispute.",
  HELD_REVIEW: "Held for a routine review before it can be paid.",
  APPROVED: "Approved after review. Payable once the holding period ends.",
  PAYABLE: "Ready to withdraw to your mobile money wallet.",
  REQUESTED: "Included in a payout that's being processed.",
  PAID: "Paid to your mobile money wallet.",
  WITHHELD: "Withheld while our team checks this referral. You'll be told the outcome.",
  DISPUTED: "Paused while a dispute about the partner payment is resolved.",
  REVERSED: "Reversed because the partner's payment was refunded, charged back or found ineligible.",
  PARTIALLY_REVERSED: "Partly reversed because part of the partner's payment was refunded.",
  EXPIRED: "The partner paid after the earning window ended, so no commission was earned.",
  NOT_ELIGIBLE: "This partner payment didn't earn a commission (see the reason).",
};
export const TP_REASON_HELP: Record<string, string> = {
  fee_kind_not_eligible: "This kind of partner payment doesn't earn commission.",
  before_window: "The payment was made before the earning window started.",
  window_expired: "The earning window for this partner has ended.",
  country_disabled: "Partner referrals aren't active in this country.",
  no_cap_for_currency: "Partner referrals aren't set up for this currency yet.",
  no_eligible_revenue: "The payment left no eligible platform fee revenue.",
  cap_reached: "You've reached the commission limit for this partner.",
  margin_protection: "Other incentives already used the share of this payment that can be paid out.",
  risk_review: "Held for a routine check.",
  large_amount: "Large commissions are checked before payment.",
  programme_off: "The partner referral programme was paused when this payment cleared.",
  not_new_partner: "This partner already worked with SeloNaChipa, so it isn't a new acquisition.",
  other_subscription: "Additional territories don't earn a new acquisition commission.",
  referral_blocked: "This referral can't earn (the referrer and partner are connected).",
  referral_suspended: "This referral was suspended after a review.",
  referrer_ineligible: "Your account wasn't eligible to earn when this payment cleared.",
};
