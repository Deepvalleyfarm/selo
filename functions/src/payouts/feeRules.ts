/**
 * Seller withdrawal fees: pure rules (no Firestore). See docs/WITHDRAWAL_FEES.md.
 *
 * Sellers are credited 100% of eligible proceeds. The commission the old per-sale rules would have taken is recorded as
 * an accrual. On withdrawal, three components may be deducted, each resolved independently, with at most ONE rule per
 * component (no stacking, so no double charging):
 *   COMMISSION      basis ACCRUED (the per-sale amounts accrued under existing contract rates, the default) or
 *                   PERCENT / FIXED on the commissionable part of the withdrawal (proceeds credited after the switch)
 *   WITHDRAWAL_FEE  percentage of the gross withdrawal, or fixed
 *   GATEWAY_FEE     the payment gateway's transfer charge as configured by an administrator (never assumed);
 *                   deductedByGateway = the gateway takes it from the transfer itself, so we never deduct it twice
 * Priority per component: seller-specific › seller category › territory › global. Country, when set, must match.
 * Identity: gross = commission + withdrawal fee + gateway fee + net payout.
 */

export type Component = "COMMISSION" | "WITHDRAWAL_FEE" | "GATEWAY_FEE";
export const COMPONENTS: Component[] = ["COMMISSION", "WITHDRAWAL_FEE", "GATEWAY_FEE"];
export const COMPONENT_LABEL: Record<Component, string> = { COMMISSION: "Platform commission", WITHDRAWAL_FEE: "Platform withdrawal fee", GATEWAY_FEE: "Payment gateway transfer fee" };

export interface FeeRule {
  id: string;
  component: Component;
  enabled: boolean;
  /** COMMISSION only. ACCRUED = collect what accrued per sale under the existing rates. */
  basis?: "ACCRUED" | "PERCENT" | "FIXED";
  /** WITHDRAWAL_FEE / GATEWAY_FEE (and COMMISSION when basis is PERCENT/FIXED via basis). */
  type?: "PERCENT" | "FIXED";
  pct?: number;
  fixedMinor?: number;
  minMinor?: number | null;
  maxMinor?: number | null;
  sellerUid?: string | null;
  sellerCategory?: string | null;
  territoryId?: string | null;
  countryCode?: string | null;
  /** GATEWAY_FEE only. */
  gateway?: string | null;
  deductedByGateway?: boolean;
  /** GATEWAY_FEE only: which ledgers it applies to (default sellers only; riders and agents are never charged seller fees). */
  roles?: string[];
  effectiveFromMs: number;
  expiresAtMs?: number | null;
}

export interface Ctx { sellerUid: string; sellerCategory: string | null; territoryId: string | null; countryCode: string; gateway: string; role: string; atMs: number }

const SELLER = 8, CATEGORY = 4, TERRITORY = 2, COUNTRY = 1;

/** Higher is more specific. Null when the rule doesn't apply to this context. */
export function ruleRank(r: FeeRule, c: Ctx): number | null {
  if (!r.enabled || r.effectiveFromMs > c.atMs || (r.expiresAtMs != null && r.expiresAtMs <= c.atMs)) return null;
  if (r.sellerUid && r.sellerUid !== c.sellerUid) return null;
  if (r.sellerCategory && r.sellerCategory !== c.sellerCategory) return null;
  if (r.territoryId && r.territoryId !== c.territoryId) return null;
  if (r.countryCode && r.countryCode !== c.countryCode) return null;
  if (r.component === "GATEWAY_FEE") {
    if (r.gateway && r.gateway !== c.gateway) return null;
    if (!(r.roles?.length ? r.roles : ["SELLER"]).includes(c.role)) return null;
  } else if (c.role !== "SELLER") return null; // seller commission and seller withdrawal fees never touch agent or rider ledgers
  return (r.sellerUid ? SELLER : 0) + (r.sellerCategory ? CATEGORY : 0) + (r.territoryId ? TERRITORY : 0) + (r.countryCode ? COUNTRY : 0);
}

/** The single applicable rule per component (most specific; ties → the latest effective date, then id). */
export function resolveRules(rules: FeeRule[], c: Ctx): Partial<Record<Component, FeeRule>> {
  const out: Partial<Record<Component, FeeRule>> = {};
  const best: Partial<Record<Component, number>> = {};
  for (const r of [...rules].sort((a, b) => b.effectiveFromMs - a.effectiveFromMs || a.id.localeCompare(b.id))) {
    const k = ruleRank(r, c);
    if (k == null) continue;
    if (best[r.component] == null || k > best[r.component]!) { best[r.component] = k; out[r.component] = r; }
  }
  return out;
}

const clampMinMax = (v: number, r: FeeRule) => {
  let x = v;
  if (r.minMinor != null) x = Math.max(x, r.minMinor);
  if (r.maxMinor != null) x = Math.min(x, r.maxMinor);
  return Math.max(0, Math.round(x));
};
const charge = (base: number, r: FeeRule, kind: "PERCENT" | "FIXED") => base <= 0 ? 0 : clampMinMax(kind === "FIXED" ? (r.fixedMinor ?? 0) : (base * (r.pct ?? 0)) / 100, r);

export interface QuoteIn {
  grossMinor: number;
  /** Proceeds credited after the switch that are still uncollected (legacy balances are never commissionable). */
  commissionableMinor: number;
  /** Sum of the per-sale commission accrued on those proceeds. */
  accruedMinor: number;
  enabled: boolean;
}

export interface Quote {
  grossMinor: number; commissionMinor: number; withdrawalFeeMinor: number; gatewayFeeMinor: number; totalDeductionsMinor: number; netMinor: number;
  /** What we send to the gateway: net, plus the gateway fee when the gateway takes it from the transfer itself. */
  disburseMinor: number;
  gatewayDeductsItself: boolean;
  commissionBasis: "ACCRUED" | "PERCENT" | "FIXED" | "NONE";
  rules: Partial<Record<Component, FeeRule>>;
}

export function quote(q: QuoteIn, rules: Partial<Record<Component, FeeRule>>): Quote {
  const gross = Math.max(0, Math.round(q.grossMinor));
  const commissionable = Math.max(0, Math.min(gross, Math.round(q.commissionableMinor)));
  if (!q.enabled) {
    // Switched off: no new fees, but commission that accrued while it was on is still owed (it was never taken at sale time).
    const owed = Math.min(gross, Math.max(0, Math.round(q.accruedMinor)));
    return { grossMinor: gross, commissionMinor: owed, withdrawalFeeMinor: 0, gatewayFeeMinor: 0, totalDeductionsMinor: owed, netMinor: gross - owed, disburseMinor: gross - owed,
      gatewayDeductsItself: false, commissionBasis: owed > 0 ? "ACCRUED" : "NONE", rules: {} };
  }
  const cr = rules.COMMISSION;
  // No commission rule configured → the accrued per-sale commission (the rates sellers already agreed to) is collected.
  const basis = cr ? (cr.basis ?? "ACCRUED") : "ACCRUED";
  const accrued = Math.max(0, Math.round(q.accruedMinor));
  const raw = basis === "ACCRUED" ? (accrued > 0 && cr ? clampMinMax(accrued, cr) : accrued)
    : charge(commissionable, cr!, basis === "FIXED" ? "FIXED" : "PERCENT"); // 0 when nothing is commissionable
  const commission = Math.min(raw, gross);
  const wr = rules.WITHDRAWAL_FEE;
  const withdrawalFee = Math.min(wr ? charge(gross, wr, wr.type ?? "PERCENT") : 0, gross - commission);
  const gr = rules.GATEWAY_FEE;
  const gatewayFee = Math.min(gr ? charge(gross - commission - withdrawalFee, gr, gr.type ?? "PERCENT") : 0, gross - commission - withdrawalFee);
  const total = commission + withdrawalFee + gatewayFee;
  const net = gross - total;
  const deducts = !!gr?.deductedByGateway && gatewayFee > 0;
  return { grossMinor: gross, commissionMinor: commission, withdrawalFeeMinor: withdrawalFee, gatewayFeeMinor: gatewayFee, totalDeductionsMinor: total, netMinor: net,
    disburseMinor: deducts ? net + gatewayFee : net, gatewayDeductsItself: deducts, commissionBasis: basis, rules };
}

/** Pro-rata split of a collected amount across accrual lines (by weight); the remainder goes to the largest line. Sums exactly. */
export function allocate(totalMinor: number, weights: number[]): number[] {
  const W = weights.reduce((a, w) => a + Math.max(0, w), 0);
  if (totalMinor <= 0 || weights.length === 0) return weights.map(() => 0);
  if (W <= 0) { const out = weights.map(() => 0); out[0] = totalMinor; return out; }
  const out = weights.map((w) => Math.floor((totalMinor * Math.max(0, w)) / W));
  const rest = totalMinor - out.reduce((a, b) => a + b, 0);
  let iMax = 0; weights.forEach((w, i) => { if (w > weights[iMax]) iMax = i; });
  out[iMax] += rest;
  return out;
}

/** Double-entry journal for a completed withdrawal. Debits = credits; gateway charges never touch platform revenue. */
export interface Journal { account: string; debitMinor: number; creditMinor: number; memo: string }
export function withdrawalJournal(uid: string, q: Pick<Quote, "grossMinor" | "commissionMinor" | "withdrawalFeeMinor" | "gatewayFeeMinor" | "netMinor">): Journal[] {
  const j: Journal[] = [{ account: `seller:${uid}:available`, debitMinor: q.grossMinor, creditMinor: 0, memo: "Gross withdrawal" }];
  if (q.commissionMinor) j.push({ account: "platform:seller_commission_revenue", debitMinor: 0, creditMinor: q.commissionMinor, memo: "Platform commission" });
  if (q.withdrawalFeeMinor) j.push({ account: "platform:withdrawal_fee_revenue", debitMinor: 0, creditMinor: q.withdrawalFeeMinor, memo: "Platform withdrawal fee" });
  if (q.gatewayFeeMinor) j.push({ account: "gateway:transfer_charges", debitMinor: 0, creditMinor: q.gatewayFeeMinor, memo: "Payment gateway transfer fee" });
  j.push({ account: `seller:${uid}:payout`, debitMinor: 0, creditMinor: q.netMinor, memo: "Net paid to the seller" });
  return j;
}

export function balanced(j: Journal[]) { return j.reduce((a, l) => a + l.debitMinor, 0) === j.reduce((a, l) => a + l.creditMinor, 0); }

export function validateRule(r: Omit<FeeRule, "id">): string | null {
  if (!COMPONENTS.includes(r.component)) return "Choose a fee component.";
  const type = r.component === "COMMISSION" ? (r.basis ?? "ACCRUED") : (r.type ?? "PERCENT");
  if (type === "PERCENT" && !(Number(r.pct) > 0 && Number(r.pct) <= 50)) return "The percentage must be more than 0 and at most 50.";
  if (type === "FIXED" && !(Number(r.fixedMinor) > 0)) return "The fixed amount must be more than 0.";
  if ((type === "FIXED" || r.minMinor != null || r.maxMinor != null) && !r.countryCode) return "Fixed amounts and minimum/maximum need a country (they're in that country's currency).";
  if (r.minMinor != null && r.maxMinor != null && r.minMinor > r.maxMinor) return "The minimum can't be more than the maximum.";
  if (r.expiresAtMs != null && r.expiresAtMs <= r.effectiveFromMs) return "The expiry must be after the effective date.";
  if (r.component !== "GATEWAY_FEE" && (r.gateway || r.deductedByGateway)) return "Only the gateway fee is gateway-specific.";
  return null;
}
