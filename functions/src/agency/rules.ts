/**
 * Agency commission rules (pure, no Firestore). See docs/AGENCY_COMMISSIONS.md.
 *
 *   BUYER → SELLER LEDGER          the purchase is credited to the seller (existing escrow + creditSellerInTx), never the agent
 *   SUCCESSFUL SALE → COMMISSION   gross = commissionable value × agreed rate (or the agreed fixed amount)
 *   COMMISSION → PLATFORM FEE      fee = gross × configured % (or a fixed fee), clamped so net is never negative
 *   NET → AGENT LEDGER             net = gross − fee, credited to the agent's own commission ledger
 *
 * All amounts are integer minor units in the order's currency.
 */

/* ------------------------------------------------------------------ statuses */

export const COMMISSION_STATUSES = ["PENDING", "ELIGIBLE", "APPROVED", "PAYABLE", "CREDITED", "WITHDRAWAL_REQUESTED", "PROCESSING", "PAID",
  "FAILED", "DISPUTED", "REVERSED", "CANCELLED"] as const;
export type CommissionStatus = (typeof COMMISSION_STATUSES)[number];
export const STATUS_LABEL: Record<CommissionStatus, string> = {
  PENDING: "Pending", ELIGIBLE: "Eligible", APPROVED: "Approved", PAYABLE: "Payable", CREDITED: "Credited to Agent Ledger",
  WITHDRAWAL_REQUESTED: "Withdrawal Requested", PROCESSING: "Processing", PAID: "Paid", FAILED: "Failed", DISPUTED: "Disputed",
  REVERSED: "Reversed", CANCELLED: "Cancelled",
};
/** Earned = the platform fee has been charged and the net belongs to the agent (until a justified reversal). */
export const EARNED: CommissionStatus[] = ["CREDITED", "WITHDRAWAL_REQUESTED", "PROCESSING", "PAID", "FAILED"];
export const FINAL: CommissionStatus[] = ["REVERSED", "CANCELLED"];

const NEXT: Record<CommissionStatus, CommissionStatus[]> = {
  PENDING: ["ELIGIBLE", "DISPUTED", "CANCELLED"],
  ELIGIBLE: ["APPROVED", "DISPUTED", "CANCELLED"],
  APPROVED: ["PAYABLE", "DISPUTED", "CANCELLED"],
  PAYABLE: ["CREDITED", "DISPUTED", "CANCELLED"],
  CREDITED: ["WITHDRAWAL_REQUESTED", "DISPUTED", "REVERSED"],
  WITHDRAWAL_REQUESTED: ["PROCESSING", "PAID", "FAILED", "CREDITED", "DISPUTED", "REVERSED"],
  PROCESSING: ["PAID", "FAILED", "DISPUTED", "REVERSED"],
  // A failed payout leaves the net in the agent ledger (the withdrawal machine restores the balance).
  FAILED: ["CREDITED", "WITHDRAWAL_REQUESTED", "REVERSED"],
  PAID: ["DISPUTED", "REVERSED"],
  // A dispute resolves to the sale's outcome: success → back on the earning path, refund → reversed/cancelled.
  DISPUTED: ["PENDING", "ELIGIBLE", "CREDITED", "PAID", "REVERSED", "CANCELLED"],
  REVERSED: [], CANCELLED: [],
};
export const canMoveCommission = (from: CommissionStatus, to: CommissionStatus) => NEXT[from]?.includes(to) ?? false;

/** Withdrawal machine status → what it means for the commissions inside that withdrawal. */
export function statusForWithdrawal(w: string): CommissionStatus | null {
  if (w === "LOCKED") return "WITHDRAWAL_REQUESTED";
  if (w === "SUBMITTED" || w === "PENDING" || w === "MANUAL_REVIEW") return "PROCESSING";
  if (w === "COMPLETED") return "PAID";
  if (w === "FAILED") return "FAILED";
  return null;
}

/* ------------------------------------------------------------------ agreement terms */

export interface AgreementTerms {
  agreementId: string; version: number; type: "PERCENT" | "FIXED"; pct: number; fixedMinor: number;
  /** Listing categories the agreement covers; empty = all. */
  categories: string[];
  /** Reverse the agent's commission when the sale is refunded (default true). */
  reverseOnRefund: boolean;
}

export function validateTerms(t: { type?: unknown; pct?: unknown; fixedMinor?: unknown }): string | null {
  if (t.type !== "PERCENT" && t.type !== "FIXED") return "Choose a percentage or a fixed commission.";
  if (t.type === "PERCENT") { const p = Number(t.pct); if (!Number.isFinite(p) || p <= 0 || p > 50) return "Commission must be more than 0% and at most 50%."; }
  if (t.type === "FIXED") { const f = Number(t.fixedMinor); if (!Number.isInteger(f) || f <= 0) return "Enter the fixed commission amount."; }
  return null;
}

/** Gross commission on the commissionable value (goods only: never delivery, buyer fees, taxes or SMS). Never above the value. */
export function grossCommission(commissionableMinor: number, t: Pick<AgreementTerms, "type" | "pct" | "fixedMinor">): number {
  const base = Math.max(0, Math.round(commissionableMinor));
  if (base === 0) return 0;
  const g = t.type === "FIXED" ? Math.round(t.fixedMinor) : Math.round((base * t.pct) / 100);
  return Math.max(0, Math.min(base, g));
}

/* ------------------------------------------------------------------ platform fee configuration */

export interface FeeConfig {
  id: string; enabled: boolean;
  countryCode: string | null; category: string | null; sellerCategory: string | null;
  type: "PERCENT" | "FIXED"; pct: number; fixedMinor: number;
  minMinor: number | null; maxMinor: number | null;
  effectiveFromMs: number; expiresAtMs: number | null; updatedAtMs?: number;
}
export interface FeeContext { countryCode: string; category: string | null; sellerCategory: string | null; atMs: number }
export interface FeeSnapshot { configId: string | null; source: "config" | "platform_default"; type: "PERCENT" | "FIXED"; pct: number; fixedMinor: number;
  minMinor: number | null; maxMinor: number | null; scope: { countryCode: string | null; category: string | null; sellerCategory: string | null } }

export function validateFeeConfig(c: Partial<FeeConfig>): string | null {
  if (c.type !== "PERCENT" && c.type !== "FIXED") return "Choose a percentage or a fixed fee.";
  if (c.type === "PERCENT" && !(Number.isFinite(c.pct) && c.pct! >= 0 && c.pct! <= 100)) return "The fee must be between 0% and 100% of the commission.";
  if (c.type === "FIXED" && !(Number.isInteger(c.fixedMinor) && c.fixedMinor! >= 0)) return "Enter the fixed fee in minor units.";
  // Fixed amounts and limits are money: they only make sense in one country's currency.
  if ((c.type === "FIXED" || c.minMinor != null || c.maxMinor != null) && !c.countryCode) return "A fixed fee or a minimum/maximum needs a country (amounts are in that country's currency).";
  if (c.minMinor != null && c.maxMinor != null && c.minMinor > c.maxMinor) return "The minimum fee is above the maximum.";
  if (!Number.isFinite(c.effectiveFromMs)) return "Choose the effective start date.";
  if (c.expiresAtMs != null && c.expiresAtMs <= c.effectiveFromMs!) return "The expiry date must be after the start date.";
  return null;
}

/** Precedence: country (4) › category (2) › seller category (1) › global (0); a combination adds up. Ties: the latest start date. */
export const specificity = (c: Pick<FeeConfig, "countryCode" | "category" | "sellerCategory">) => (c.countryCode ? 4 : 0) + (c.category ? 2 : 0) + (c.sellerCategory ? 1 : 0);

export function matches(c: FeeConfig, x: FeeContext): boolean {
  if (!c.enabled || c.effectiveFromMs > x.atMs || (c.expiresAtMs != null && c.expiresAtMs <= x.atMs)) return false;
  if (c.countryCode && c.countryCode !== x.countryCode) return false;
  if (c.category && c.category !== x.category) return false;
  if (c.sellerCategory && c.sellerCategory !== x.sellerCategory) return false;
  return true;
}

/** The fee that applies at x.atMs. Without any configuration: the platform's existing agentPlatformCutPct. */
export function resolveFee(configs: FeeConfig[], x: FeeContext, platformDefaultPct: number): FeeSnapshot {
  const best = configs.filter((c) => matches(c, x))
    .sort((a, b) => specificity(b) - specificity(a) || b.effectiveFromMs - a.effectiveFromMs || (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0))[0];
  if (!best) return { configId: null, source: "platform_default", type: "PERCENT", pct: Math.max(0, Number(platformDefaultPct) || 0), fixedMinor: 0, minMinor: null, maxMinor: null,
    scope: { countryCode: null, category: null, sellerCategory: null } };
  return { configId: best.id, source: "config", type: best.type, pct: best.pct, fixedMinor: best.fixedMinor, minMinor: best.minMinor, maxMinor: best.maxMinor,
    scope: { countryCode: best.countryCode, category: best.category, sellerCategory: best.sellerCategory } };
}

/** Fee on the agent's gross commission (never on the purchase). Net can't go negative. */
export function platformFee(grossMinor: number, f: Pick<FeeSnapshot, "type" | "pct" | "fixedMinor" | "minMinor" | "maxMinor">) {
  const gross = Math.max(0, Math.round(grossMinor));
  let fee = f.type === "FIXED" ? Math.round(f.fixedMinor) : Math.round((gross * f.pct) / 100);
  if (f.minMinor != null) fee = Math.max(fee, f.minMinor);
  if (f.maxMinor != null) fee = Math.min(fee, f.maxMinor);
  fee = Math.max(0, Math.min(gross, fee));
  return { grossMinor: gross, feeMinor: fee, netMinor: gross - fee };
}

/* ------------------------------------------------------------------ double-entry postings */

/**
 * Accounts (one balanced posting = debit one account, credit another, same amount):
 *   seller:{uid}:proceeds        the seller's Selo Ledger balance
 *   seller:{uid}:reserve         the commission obligation set aside from the seller's proceeds
 *   agent:{uid}:entitlement      the agent's gross commission entitlement
 *   platform:agency_fee          SeloNaChipa platform fee revenue
 *   agent:{uid}:wallet           the agent's commission ledger (withdrawable)
 *   agent:{uid}:payout           money actually paid out to the agent's mobile money
 */
export type Posting = { step: string; debit: string; credit: string; amountMinor: number };
export const A = {
  proceeds: (s: string) => `seller:${s}:proceeds`, reserve: (s: string) => `seller:${s}:reserve`, entitlement: (a: string) => `agent:${a}:entitlement`,
  fee: "platform:agency_fee", wallet: (a: string) => `agent:${a}:wallet`, payout: (a: string) => `agent:${a}:payout`,
};

export const reservePostings = (seller: string, amount: number): Posting[] =>
  amount > 0 ? [{ step: "SELLER_COMMISSION_OBLIGATION", debit: A.proceeds(seller), credit: A.reserve(seller), amountMinor: amount }] : [];

export function earnPostings(seller: string, agent: string, c: { grossMinor: number; feeMinor: number; netMinor: number }): Posting[] {
  return [
    { step: "AGENT_GROSS_ENTITLEMENT", debit: A.reserve(seller), credit: A.entitlement(agent), amountMinor: c.grossMinor },
    { step: "PLATFORM_FEE_REVENUE", debit: A.entitlement(agent), credit: A.fee, amountMinor: c.feeMinor },
    { step: "AGENT_NET_COMMISSION", debit: A.entitlement(agent), credit: A.wallet(agent), amountMinor: c.netMinor },
  ].filter((p) => p.amountMinor > 0);
}

/** Cancelled before it was earned: the reserve goes back to the seller. No platform fee was ever charged. */
export const releasePostings = (seller: string, reserved: number): Posting[] =>
  reserved > 0 ? [{ step: "SELLER_OBLIGATION_RELEASED", debit: A.reserve(seller), credit: A.proceeds(seller), amountMinor: reserved }] : [];

/** Earned, then refunded: every earning posting is mirrored and the reserve returns to the seller. Originals are kept. */
export function reversalPostings(seller: string, agent: string, c: { grossMinor: number; feeMinor: number; netMinor: number }): Posting[] {
  return [
    { step: "REVERSE_AGENT_NET_COMMISSION", debit: A.wallet(agent), credit: A.entitlement(agent), amountMinor: c.netMinor },
    { step: "REVERSE_PLATFORM_FEE_REVENUE", debit: A.fee, credit: A.entitlement(agent), amountMinor: c.feeMinor },
    { step: "REVERSE_AGENT_GROSS_ENTITLEMENT", debit: A.entitlement(agent), credit: A.reserve(seller), amountMinor: c.grossMinor },
    { step: "SELLER_OBLIGATION_RELEASED", debit: A.reserve(seller), credit: A.proceeds(seller), amountMinor: c.grossMinor },
  ].filter((p) => p.amountMinor > 0);
}

export const payoutPostings = (agent: string, amount: number): Posting[] =>
  amount > 0 ? [{ step: "AGENT_PAYOUT", debit: A.wallet(agent), credit: A.payout(agent), amountMinor: amount }] : [];

/** Net movement per account; a balanced set sums to zero. */
export function balances(ps: Posting[]): Record<string, number> {
  const b: Record<string, number> = {};
  for (const p of ps) { b[p.debit] = (b[p.debit] ?? 0) - p.amountMinor; b[p.credit] = (b[p.credit] ?? 0) + p.amountMinor; }
  return b;
}

/* ------------------------------------------------------------------ reconciliation */

export interface ReconRow {
  commissionId: string; orderId: string; sellerUid: string; agentUid: string; status: CommissionStatus;
  grossMinor: number; feeMinor: number; netMinor: number; reservedMinor: number;
  postings: (Posting & { entryId: string })[];
  /** Escrow ledger lines for the order: who received the purchase money. */
  proceeds: { partyUid: string | null; leg: string; amountMinor: number }[];
  platformRevenueMinor: number; agentLedgerMinor: number; sellerReserveLedgerMinor: number;
  paidOutMinor: number;
}
export type ReconIssue = { commissionId: string; orderId: string; issue: string; detail: string };

export function reconcile(r: ReconRow): ReconIssue[] {
  const out: ReconIssue[] = [];
  const add = (issue: string, detail: string) => out.push({ commissionId: r.commissionId, orderId: r.orderId, issue, detail });
  const earned = EARNED.includes(r.status) || r.status === "DISPUTED" && r.postings.some((p) => p.step === "AGENT_NET_COMMISSION");
  const reversed = r.status === "REVERSED";
  if (r.grossMinor !== r.feeMinor + r.netMinor && (earned || reversed)) add("split_mismatch", `gross ${r.grossMinor} ≠ fee ${r.feeMinor} + net ${r.netMinor}`);
  // Beneficiary: purchase proceeds only ever go to the seller; the agent never receives a purchase leg.
  for (const p of r.proceeds) {
    if (p.partyUid === r.agentUid) add("wrong_beneficiary", `${p.leg} ${p.amountMinor} credited to the agent`);
    else if (p.leg === "seller_proceeds" && p.partyUid !== r.sellerUid) add("wrong_beneficiary", `seller proceeds credited to ${p.partyUid}`);
  }
  const steps = new Map<string, number>();
  for (const p of r.postings) steps.set(p.step, (steps.get(p.step) ?? 0) + 1);
  // The obligation may be posted twice (set aside at seller credit + a top-up from the seller's balance); everything else once per commission.
  for (const [s, n] of steps) if (n > 1 && !["AGENT_PAYOUT", "SELLER_COMMISSION_OBLIGATION"].includes(s)) add("duplicate_posting", `${s} posted ${n} times`);
  if ((steps.get("SELLER_COMMISSION_OBLIGATION") ?? 0) > 2) add("duplicate_posting", "seller obligation posted more than twice");
  const sum = (s: string) => r.postings.filter((p) => p.step === s).reduce((a, p) => a + p.amountMinor, 0);
  if (sum("SELLER_COMMISSION_OBLIGATION") !== r.reservedMinor) add("missing_posting", `seller obligation posted ${sum("SELLER_COMMISSION_OBLIGATION")}, expected ${r.reservedMinor}`);
  if (earned || reversed) {
    if (sum("AGENT_GROSS_ENTITLEMENT") !== r.grossMinor) add("missing_posting", `gross entitlement posted ${sum("AGENT_GROSS_ENTITLEMENT")}, expected ${r.grossMinor}`);
    if (sum("PLATFORM_FEE_REVENUE") !== r.feeMinor) add("missing_posting", `platform fee posted ${sum("PLATFORM_FEE_REVENUE")}, expected ${r.feeMinor}`);
    if (sum("AGENT_NET_COMMISSION") !== r.netMinor) add("missing_posting", `net commission posted ${sum("AGENT_NET_COMMISSION")}, expected ${r.netMinor}`);
  } else if (sum("PLATFORM_FEE_REVENUE") > 0 || sum("AGENT_NET_COMMISSION") > 0) add("fee_before_earned", `${r.status} commission has fee/net postings`);
  const expectRevenue = reversed ? 0 : earned ? r.feeMinor : 0;
  if (r.platformRevenueMinor !== expectRevenue) add("platform_revenue_mismatch", `platform revenue ${r.platformRevenueMinor}, expected ${expectRevenue}`);
  const expectAgent = reversed ? 0 : earned ? r.netMinor : 0;
  if (r.agentLedgerMinor !== expectAgent) add("agent_ledger_mismatch", `agent ledger ${r.agentLedgerMinor}, expected ${expectAgent}`);
  const expectReserve = (FINAL.includes(r.status)) ? 0 : r.reservedMinor;
  if (r.sellerReserveLedgerMinor !== -expectReserve) add("seller_ledger_mismatch", `seller commission lines ${r.sellerReserveLedgerMinor}, expected ${-expectReserve}`);
  const b = balances(r.postings);
  const total = Object.values(b).reduce((a, v) => a + v, 0);
  if (total !== 0) add("unbalanced", `postings sum to ${total}`);
  if (r.status === "PAID" && r.paidOutMinor <= 0) add("paid_without_payout", "status Paid with no payout posting");
  return out;
}

/** A short, stable buyer reference for agents (never the buyer's name, number or account id). */
export function buyerRef(buyerUid: string): string {
  let h = 2166136261;
  for (const ch of String(buyerUid)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; }
  return `B-${h.toString(36).toUpperCase().padStart(6, "0").slice(-6)}`;
}
