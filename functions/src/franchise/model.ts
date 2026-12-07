/**
 * Franchise Phase 4 — pure rules (no I/O, unit-tested): territories, fee rules and pricing, subscription states, invoices.
 *
 * The annual territorial franchise subscription is a fee a Territory Partner pays the platform for operating rights in
 * territories. It is NOT a wallet, float, merchant or rider balance, and it is never deducted from transaction money.
 * Its ledger (franchiseLedger) is separate from platformRevenue, escrow, rider and merchant ledgers.
 *
 * Amounts are integer minor units of the territory's country currency (ngwee for ZMW). Every territory in a subscription
 * must share one currency.
 */

export type TerritoryType = "country" | "province" | "city" | "zone" | "custom";
export const TERRITORY_TYPES: TerritoryType[] = ["country", "province", "city", "zone", "custom"];
export type MarketCategory = "S" | "M" | "L" | "XL";
export const MARKET_CATEGORIES: MarketCategory[] = ["S", "M", "L", "XL"];
/** How a subordinate territory is priced when its parent is in the same subscription (spec §3.2: never charged twice by default). */
export type SubordinatePolicy = "included_in_parent" | "charged_separately" | "combined_fee";

export interface Territory {
  id: string; name: string; type: TerritoryType; countryCode: string; areaIds: string[];
  parentTerritoryId: string | null; subordinatePolicy: SubordinatePolicy; subordinateFeePct?: number;
  exclusive: boolean; marketCategory: MarketCategory | null;
  indicators?: Partial<Record<Indicator, number>>;
  status: "active" | "inactive";
}

/* ------------------------------------------------------------------ fee rules */

export type Indicator = "population" | "commercialActivity" | "addressableMarket" | "transactionPotential" | "merchants" | "economicActivity";
export const INDICATORS: Indicator[] = ["population", "commercialActivity", "addressableMarket", "transactionPotential", "merchants", "economicActivity"];

/** Who is liable, charged, collects, remits, and receives a fee, and how it's accounted — independently configured (spec §4.3). */
export type Party = "territory_partner" | "platform" | "seller" | "restaurant" | "courier_company" | "rider" | "buyer";
export interface FeeParties { liable: Party; charged: Party; collector: Party; remitter: Party; recipient: Party; accounting: "franchise_subscription_revenue" }
export const DEFAULT_FEE_PARTIES: FeeParties = { liable: "territory_partner", charged: "territory_partner", collector: "platform", remitter: "territory_partner", recipient: "platform", accounting: "franchise_subscription_revenue" };
/** The annual subscription can only be charged to the partner and received by the platform (spec §4.3, §4.4). */
export function feePartyProblems(p: FeeParties): string[] {
  const out: string[] = [];
  if (p.charged !== "territory_partner") out.push("The franchise subscription can only be charged to the Territory Partner.");
  if (p.liable !== "territory_partner") out.push("Only the Territory Partner can be liable for its franchise subscription.");
  if (p.recipient !== "platform") out.push("The franchise subscription is received by the platform.");
  if ((["buyer", "seller", "restaurant", "courier_company", "rider"] as Party[]).some((x) => [p.liable, p.charged, p.remitter].includes(x)))
    out.push("Buyers, sellers, restaurants, couriers and riders are never made responsible for a partner's franchise subscription.");
  return out;
}

export interface FeeRule {
  id: string; countryCode: string; currency: string;
  effectiveFromMs: number; effectiveToMs: number | null; status: "active" | "retired";
  /** A: fixed annual price by territory type (city, province, country, ...). */
  fixedByType: Partial<Record<TerritoryType, number>>;
  /** B: annual price by market category; and an optional indicator formula giving a RECOMMENDATION only. */
  byMarketCategory: Partial<Record<MarketCategory, number>>;
  indicatorWeights?: Partial<Record<Indicator, number>>; indicatorMin?: number; indicatorMax?: number;
  /** Custom price for an individual territory (overrides everything above). */
  territoryOverrides: Record<string, number>;
  /** Combined-territory discount: % off the total when a subscription covers at least minTerritories priced territories. */
  bundles: { minTerritories: number; discountPct: number }[];
  renewalDiscountPct: number;
  promo: { pct: number; fromMs: number; toMs: number; label: string } | null;
  parties: FeeParties;
}

export function ruleProblems(r: Partial<FeeRule>): string[] {
  const out: string[] = [];
  const money = (v: unknown) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 10_000_000_000;
  if (!r.countryCode || !/^[A-Z]{2}$/.test(r.countryCode)) out.push("Country code must be two letters.");
  if (!r.currency || !/^[A-Z]{3}$/.test(r.currency)) out.push("Currency must be a 3-letter code.");
  if (!Number.isFinite(r.effectiveFromMs)) out.push("Set an effective date.");
  if (r.effectiveToMs != null && !(r.effectiveToMs! > r.effectiveFromMs!)) out.push("The end date must be after the start date.");
  for (const [k, v] of Object.entries(r.fixedByType ?? {})) if (!TERRITORY_TYPES.includes(k as TerritoryType) || !money(v)) out.push(`Fixed price for ${k} must be a whole amount in minor units.`);
  for (const [k, v] of Object.entries(r.byMarketCategory ?? {})) if (!MARKET_CATEGORIES.includes(k as MarketCategory) || !money(v)) out.push(`Market-size price for ${k} must be a whole amount.`);
  for (const [k, v] of Object.entries(r.territoryOverrides ?? {})) if (!money(v)) out.push(`Override for ${k} must be a whole amount.`);
  for (const b of r.bundles ?? []) if (!(Number.isInteger(b.minTerritories) && b.minTerritories >= 2 && b.discountPct >= 0 && b.discountPct <= 90)) out.push("Bundle: at least 2 territories and 0–90% discount.");
  if (!(Number(r.renewalDiscountPct ?? 0) >= 0 && Number(r.renewalDiscountPct ?? 0) <= 90)) out.push("Renewal discount must be 0–90%.");
  if (r.promo && !(r.promo.pct >= 0 && r.promo.pct <= 90 && r.promo.toMs > r.promo.fromMs)) out.push("Promotion: 0–90% with an end after its start.");
  out.push(...feePartyProblems(r.parties ?? DEFAULT_FEE_PARTIES));
  return out;
}

/** The rule in force for a country at a time (latest effectiveFrom ≤ at, not ended). */
export function ruleAt(rules: FeeRule[], countryCode: string, atMs: number): FeeRule | null {
  return rules.filter((r) => r.status === "active" && r.countryCode === countryCode && r.effectiveFromMs <= atMs && (r.effectiveToMs == null || atMs < r.effectiveToMs))
    .sort((a, b) => b.effectiveFromMs - a.effectiveFromMs)[0] ?? null;
}

/** Market-size recommendation from indicators (never applied automatically; a Super Admin decides). */
export function recommendedFee(t: Pick<Territory, "indicators">, r: FeeRule): number | null {
  const w = r.indicatorWeights ?? {};
  const keys = INDICATORS.filter((k) => w[k] != null && t.indicators?.[k] != null);
  if (!keys.length) return null;
  const raw = keys.reduce((a, k) => a + Number(w[k]) * Number(t.indicators![k]), 0);
  return Math.round(Math.min(r.indicatorMax ?? Infinity, Math.max(r.indicatorMin ?? 0, raw)));
}

export type PriceLine = { territoryId: string; name: string; basis: "override" | "market_size" | "fixed_type" | "included_in_parent" | "combined_fee" | "none"; amount: number; note: string };
export type Pricing = { currency: string; ruleId: string; lines: PriceLine[]; listTotal: number; discounts: { label: string; amount: number }[]; total: number; problems: string[] };

/**
 * Annual price of a set of territories for one partner.
 * Order: territory override → market category → fixed by type. A subordinate whose parent is in the same set follows
 * its subordinatePolicy (included = 0; combined = subordinateFeePct of its own price; separately = full price).
 * Then the bundle discount (largest qualifying), renewal discount and promotion apply to the total.
 * A manual negotiated amount (Super Admin) replaces the computed total and is recorded with its reason by the caller.
 */
export function priceTerritories(territories: Territory[], rule: FeeRule | null, opts: { atMs: number; renewal?: boolean }): Pricing {
  const problems: string[] = [];
  if (!rule) return { currency: "", ruleId: "", lines: [], listTotal: 0, discounts: [], total: 0, problems: ["No fee rule is in force for this country and date."] };
  if (territories.some((t) => t.countryCode !== rule.countryCode)) problems.push("All territories in one subscription must be in the rule's country.");
  if (new Set(territories.map((t) => t.id)).size !== territories.length) problems.push("A territory appears twice.");
  const ids = new Set(territories.map((t) => t.id));
  const base = (t: Territory): { amount: number; basis: PriceLine["basis"]; note: string } => {
    if (rule.territoryOverrides[t.id] != null) return { amount: rule.territoryOverrides[t.id], basis: "override", note: "Custom price for this territory" };
    if (t.marketCategory && rule.byMarketCategory[t.marketCategory] != null) return { amount: rule.byMarketCategory[t.marketCategory]!, basis: "market_size", note: `Market category ${t.marketCategory}` };
    if (rule.fixedByType[t.type] != null) return { amount: rule.fixedByType[t.type]!, basis: "fixed_type", note: `Fixed ${t.type} price` };
    return { amount: 0, basis: "none", note: "No price configured" };
  };
  const lines: PriceLine[] = territories.map((t) => {
    const b = base(t);
    if (b.basis === "none") problems.push(`No price is configured for ${t.name}.`);
    // Walk up: is any ancestor in the same subscription?
    const parentInSet = t.parentTerritoryId && ids.has(t.parentTerritoryId);
    if (parentInSet && t.subordinatePolicy === "included_in_parent") return { territoryId: t.id, name: t.name, basis: "included_in_parent", amount: 0, note: "Included in the parent territory's fee" };
    if (parentInSet && t.subordinatePolicy === "combined_fee") {
      const pct = Math.max(0, Math.min(100, Number(t.subordinateFeePct ?? 50)));
      return { territoryId: t.id, name: t.name, basis: "combined_fee", amount: Math.round((b.amount * pct) / 100), note: `${pct}% of its price, combined with the parent` };
    }
    return { territoryId: t.id, name: t.name, ...b };
  });
  const listTotal = lines.reduce((a, l) => a + l.amount, 0);
  const discounts: { label: string; amount: number }[] = [];
  let running = listTotal;
  const priced = lines.filter((l) => l.amount > 0).length;
  const bundle = [...rule.bundles].filter((b) => priced >= b.minTerritories).sort((a, b) => b.discountPct - a.discountPct)[0];
  const take = (label: string, pct: number) => { const d = Math.round((running * pct) / 100); if (d > 0) { discounts.push({ label, amount: d }); running -= d; } };
  if (bundle) take(`Combined territories (${bundle.minTerritories}+) −${bundle.discountPct}%`, bundle.discountPct);
  if (opts.renewal && rule.renewalDiscountPct > 0) take(`Renewal −${rule.renewalDiscountPct}%`, rule.renewalDiscountPct);
  if (rule.promo && opts.atMs >= rule.promo.fromMs && opts.atMs < rule.promo.toMs && rule.promo.pct > 0) take(`${rule.promo.label || "Promotion"} −${rule.promo.pct}%`, rule.promo.pct);
  return { currency: rule.currency, ruleId: rule.id, lines, listTotal, discounts, total: running, problems };
}

/* ------------------------------------------------------------------ tax */

export type TaxConfig = { mode: "not_configured" | "none" | "inclusive" | "exclusive"; ratePct: number; label: string };
/** Split an amount into net and tax. "not_configured" blocks invoicing (decision B7 must be made per country first). */
export function applyTax(amount: number, t: TaxConfig): { net: number; tax: number; gross: number } {
  if (t.mode === "not_configured") throw new Error("Tax treatment for this country isn't configured yet. Set it under Countries before invoicing.");
  if (t.mode === "none" || !t.ratePct) return { net: amount, tax: 0, gross: amount };
  if (t.mode === "inclusive") { const net = Math.round(amount / (1 + t.ratePct / 100)); return { net, tax: amount - net, gross: amount }; }
  const tax = Math.round((amount * t.ratePct) / 100);
  return { net: amount, tax, gross: amount + tax };
}

/* ------------------------------------------------------------------ subscription states */

export type SubStatus = "PENDING" | "ACTIVE" | "RENEWAL_DUE" | "OVERDUE" | "GRACE_PERIOD" | "EXPIRED" | "SUSPENDED" | "TERMINATED";
export interface SubPolicy { renewalDueDays: number; invoiceDueDays: number; graceDays: number; reminderDays: number[]; accessDuringGrace: boolean }
export const DEFAULT_SUB_POLICY: SubPolicy = { renewalDueDays: 30, invoiceDueDays: 14, graceDays: 14, reminderDays: [60, 30, 14, 7, 1], accessDuringGrace: true };
const DAY = 86_400_000;

export interface SubState {
  status: SubStatus; startMs: number | null; expiresMs: number | null;
  /** Unpaid renewal invoice (for the next term), if any, with its due date. */
  renewalInvoice: { dueMs: number; outstanding: number } | null;
  manual: "SUSPENDED" | "TERMINATED" | null;
}

/** Status from dates and payments. Manual suspension/termination always wins; TERMINATED is final. */
export function computeStatus(s: SubState, nowMs: number, p: SubPolicy = DEFAULT_SUB_POLICY): SubStatus {
  if (s.manual) return s.manual;
  if (s.startMs == null || s.expiresMs == null) return "PENDING";           // first year not yet paid
  if (nowMs < s.expiresMs) {
    if (s.renewalInvoice && s.renewalInvoice.outstanding > 0 && nowMs >= s.renewalInvoice.dueMs) return "OVERDUE";
    return nowMs >= s.expiresMs - p.renewalDueDays * DAY ? "RENEWAL_DUE" : "ACTIVE";
  }
  return nowMs < s.expiresMs + p.graceDays * DAY ? "GRACE_PERIOD" : "EXPIRED";
}

/** Does a subscription in this status give the partner operating access to its territories? */
export function hasOperatingAccess(status: SubStatus, p: SubPolicy = DEFAULT_SUB_POLICY) {
  return status === "ACTIVE" || status === "RENEWAL_DUE" || status === "OVERDUE" || (status === "GRACE_PERIOD" && p.accessDuringGrace);
}

/** Which reminder (days before expiry, or "grace" during grace) is due now and not yet sent. */
export function dueReminder(expiresMs: number | null, nowMs: number, sent: string[], p: SubPolicy = DEFAULT_SUB_POLICY): string | null {
  if (expiresMs == null) return null;
  const daysLeft = Math.ceil((expiresMs - nowMs) / DAY);
  if (daysLeft <= 0) return nowMs < expiresMs + p.graceDays * DAY && !sent.includes("grace") ? "grace" : null;
  // the smallest threshold we've reached that hasn't been sent (so a late run sends one reminder, not five)
  const reached = [...p.reminderDays].sort((a, b) => a - b).find((d) => daysLeft <= d && !sent.includes(`d${d}`));
  return reached != null ? `d${reached}` : null;
}

/** Next term after a paid renewal: continuous from the old expiry if paid before it ended (or in grace), else from payment. */
export function nextTerm(expiresMs: number | null, paidAtMs: number, p: SubPolicy = DEFAULT_SUB_POLICY): { startMs: number; expiresMs: number } {
  const start = expiresMs != null && paidAtMs < expiresMs + p.graceDays * DAY ? Math.max(expiresMs, 0) : paidAtMs;
  const d = new Date(start); d.setUTCFullYear(d.getUTCFullYear() + 1);
  return { startMs: start, expiresMs: d.getTime() };
}
