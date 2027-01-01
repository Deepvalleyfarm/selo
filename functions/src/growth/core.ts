/**
 * SeloNaChipa Growth Network — pure rules (no database). Unit-tested in test/growth.test.ts.
 *
 * Governing principle: reward real business, not recruitment. Nothing here pays for a registration, an entry fee or
 * a recruit. Rewards come only from the eligible platform contribution of settled, completed transactions, are capped
 * by a pool that is a fixed share of that contribution, and are closed-loop credits (never cash).
 */

export type GrowthRole = "BUYER" | "SELLER" | "RIDER" | "RESTAURANT";
export const GROWTH_ROLES: GrowthRole[] = ["BUYER", "SELLER", "RIDER", "RESTAURANT"];
export type Category = "product" | "restaurant" | "parcel" | "delivery" | "promotion" | "subscription" | "property" | "service";
export const CATEGORIES: Category[] = ["product", "restaurant", "parcel", "delivery", "promotion", "subscription", "property", "service"];
export type Actor = "customer" | "merchant" | "rider";

export interface CategoryRule { enabled: boolean; l1Pct: number; l2Pct: number; actors: Actor[] }
export interface Tier { name: string; minRevenueClients: number; minContributionNgwee: number }

export interface GrowthConfig {
  enabled: boolean;               // referral identity, links, attribution and dashboards
  accrualEnabled: boolean;        // global emergency switch: false stops new commissions and campaign rewards
  campaignsEnabled: boolean;
  roles: Record<GrowthRole, boolean>;
  maxDepth: 1 | 2 | 3;
  level2Enabled: boolean;         // second-level commissions (needs legalReview.level2Approved)
  legalReview: { level2Approved: boolean; level3Approved: boolean; note: string };
  allocationCapPct: number;       // commission pool = eligible contribution × this
  categories: Record<Category, CategoryRule>;
  costs: { vatPct: number; vatInclusive: boolean; collectionCostPct: number; variableCostNgwee: number };
  settlementDelayHours: number;
  minRewardNgwee: number;
  maxRewardPerTxNgwee: number;
  maxRewardPerUserMonthNgwee: number;
  monthlyBudgetNgwee: number;
  totalBudgetNgwee: number;
  rewardExpiryDays: number;
  autoApprove: boolean;
  manualReviewAboveNgwee: number;
  qualification: { BUYER: number; SELLER: number; RIDER: number; RESTAURANT: number; inactiveDays: number };
  redemption: { enabled: boolean; maxPctOfOrder: number; categories: Record<Category, boolean> };
  risk: { maxSignupsPerSponsorPerDay: number; pairTxPerWeek: number; holdLevels: RiskLevel[] };
  tiers: Tier[];
  termsVersion: string;
  notifySms: boolean;
}

export type RiskLevel = "low" | "medium" | "high" | "suspicious" | "under_investigation";
export const RISK_LEVELS: RiskLevel[] = ["low", "medium", "high", "suspicious", "under_investigation"];

const cat = (l1Pct: number, l2Pct: number, actors: Actor[]): CategoryRule => ({ enabled: true, l1Pct, l2Pct, actors });

export const GROWTH_DEFAULTS: GrowthConfig = {
  enabled: true,
  accrualEnabled: false, // off until finance switches it on after the controls are signed off
  campaignsEnabled: true,
  roles: { BUYER: true, SELLER: true, RIDER: true, RESTAURANT: true },
  maxDepth: 2,
  level2Enabled: false, // needs a Zambian legal and regulatory review first
  legalReview: { level2Approved: false, level3Approved: false, note: "" },
  allocationCapPct: 20,
  categories: {
    product: cat(5, 2, ["customer", "merchant"]),
    restaurant: cat(5, 2, ["customer", "merchant"]),
    delivery: cat(3, 1, ["rider"]),
    parcel: cat(5, 2, ["customer", "rider"]),
    promotion: cat(5, 2, ["merchant"]),
    subscription: { enabled: false, l1Pct: 0, l2Pct: 0, actors: ["merchant"] },
    // Real Estate: the buyer's direct referrer earns a share of SeloNaChipa's commission on a settled sale. The share itself is
    // set per country in the Real Estate fees (re.share.buyer_referrer_pct) and passed with each sale; this switch turns it on or off.
    property: cat(15, 0, ["customer"]),
    // Car services: a share of SeloNaChipa's commission, for whoever invited the customer or the provider. Same rates as products.
    service: cat(5, 2, ["customer", "merchant"]),
  },
  costs: { vatPct: 16.5, vatInclusive: true, collectionCostPct: 2.5, variableCostNgwee: 50 },
  settlementDelayHours: 72,
  minRewardNgwee: 10,
  maxRewardPerTxNgwee: 5_000,
  maxRewardPerUserMonthNgwee: 50_000,
  monthlyBudgetNgwee: 500_000,
  totalBudgetNgwee: 5_000_000,
  rewardExpiryDays: 180,
  autoApprove: true,
  manualReviewAboveNgwee: 2_000,
  qualification: { BUYER: 1, SELLER: 1, RIDER: 5, RESTAURANT: 1, inactiveDays: 60 },
  redemption: { enabled: true, maxPctOfOrder: 50, categories: { product: true, restaurant: true, parcel: true, delivery: true, promotion: true, subscription: false, property: false, service: false } },
  risk: { maxSignupsPerSponsorPerDay: 10, pairTxPerWeek: 5, holdLevels: ["high", "suspicious", "under_investigation"] },
  tiers: [
    { name: "Starter", minRevenueClients: 0, minContributionNgwee: 0 },
    { name: "Bronze", minRevenueClients: 1, minContributionNgwee: 10_000 },
    { name: "Silver", minRevenueClients: 5, minContributionNgwee: 100_000 },
    { name: "Gold", minRevenueClients: 15, minContributionNgwee: 500_000 },
    { name: "Platinum", minRevenueClients: 40, minContributionNgwee: 2_000_000 },
    { name: "Enterprise Growth Partner", minRevenueClients: 100, minContributionNgwee: 10_000_000 },
  ],
  termsVersion: "2026-12-v1",
  notifySms: false,
};

const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);
function deepMerge<T>(base: T, over: unknown): T {
  if (!isObj(over) || !isObj(base)) return (over === undefined ? base : over) as T;
  const out: Record<string, any> = { ...(base as any) };
  for (const [k, v] of Object.entries(over)) out[k] = isObj(v) && isObj((base as any)[k]) ? deepMerge((base as any)[k], v) : v === undefined ? (base as any)[k] : v;
  return out as T;
}
/** Stored config over the defaults (missing keys keep their default). */
export const withDefaults = (stored: unknown): GrowthConfig => deepMerge(GROWTH_DEFAULTS, stored);

/** Problems with a proposed configuration; empty = acceptable. Rejects anything that could pay out more than the pool. */
export function configProblems(c: GrowthConfig): string[] {
  const p: string[] = [];
  const pct = (v: number, name: string, max = 100) => { if (!Number.isFinite(v) || v < 0 || v > max) p.push(`${name} must be between 0 and ${max}%.`); };
  pct(c.allocationCapPct, "Reward allocation", 50);
  if (![1, 2, 3].includes(c.maxDepth)) p.push("Maximum depth must be 1, 2 or 3.");
  if (c.maxDepth >= 2 && c.level2Enabled && !c.legalReview?.level2Approved) p.push("Second-level commissions need the legal review recorded as approved first.");
  if (c.maxDepth === 3 && !c.legalReview?.level3Approved) p.push("A third level needs a separate legal and financial approval.");
  for (const k of CATEGORIES) {
    const r = c.categories[k];
    if (!r) { p.push(`Missing settings for ${k}.`); continue; }
    pct(r.l1Pct, `${k} direct rate`); pct(r.l2Pct, `${k} second-level rate`);
    if (r.enabled && r.l1Pct + (c.level2Enabled ? r.l2Pct : 0) > c.allocationCapPct)
      p.push(`${k}: direct + second-level (${r.l1Pct + r.l2Pct}%) is more than the reward allocation (${c.allocationCapPct}%).`);
    if (!Array.isArray(r.actors) || r.actors.some((a) => !["customer", "merchant", "rider"].includes(a))) p.push(`${k}: unknown participant.`);
  }
  if (c.categories.subscription?.enabled) p.push("Registration and subscription fees can't earn commission (that would reward joining, not business).");
  pct(c.costs.vatPct, "VAT", 30); pct(c.costs.collectionCostPct, "Payment processing cost", 15);
  if (!(c.costs.variableCostNgwee >= 0)) p.push("Variable cost can't be negative.");
  if (!(c.totalBudgetNgwee > 0)) p.push("Set a total programme budget (an unlimited budget isn't allowed).");
  if (!(c.monthlyBudgetNgwee > 0)) p.push("Set a monthly budget.");
  if (c.monthlyBudgetNgwee > c.totalBudgetNgwee) p.push("The monthly budget can't be more than the total budget.");
  if (!(c.maxRewardPerTxNgwee > 0)) p.push("Set a maximum reward per transaction.");
  if (!(c.maxRewardPerUserMonthNgwee > 0)) p.push("Set a maximum reward per user per month.");
  if (!(c.rewardExpiryDays >= 30 && c.rewardExpiryDays <= 730)) p.push("Rewards must expire between 30 and 730 days after approval.");
  if (!(c.settlementDelayHours >= 0 && c.settlementDelayHours <= 24 * 60)) p.push("Settlement delay must be 0–60 days.");
  pct(c.redemption.maxPctOfOrder, "Redeemable share of an order");
  for (const r of GROWTH_ROLES) if (!(Number(c.qualification[r]) >= 1)) p.push(`${r}: at least one settled transaction is needed to qualify.`);
  if (!Array.isArray(c.tiers) || !c.tiers.length) p.push("Define at least one achievement level.");
  return p;
}

/* ------------------------------------------------------------ contribution */

export interface ContributionInput {
  revenueNgwee: number;        // realised platform revenue for the transaction (fees, commissions; refunds already netted)
  collectedNgwee: number;      // money actually collected from the payer (processing charges are on this)
  creditFundedNgwee: number;   // reward credits used to pay — no commission on credit-funded value
  passThroughNgwee?: number;   // anything inside revenue that belongs to someone else (insurer premiums etc.)
  extraCostNgwee?: number;     // platform-funded bonuses / discounts on this transaction
}
export interface Contribution { revenueNgwee: number; taxNgwee: number; processingNgwee: number; variableNgwee: number;
  creditFundedNgwee: number; passThroughNgwee: number; extraCostNgwee: number; eligibleNgwee: number }

/**
 * Eligible platform contribution = realised revenue − taxes − pass-through − payment processing − variable costs
 * − credit-funded value − platform-funded extras. Never below zero (a loss-making transaction earns nothing).
 */
export function contribution(i: ContributionInput, costs: GrowthConfig["costs"]): Contribution {
  const revenue = Math.max(0, Math.round(i.revenueNgwee));
  const pass = Math.max(0, Math.round(i.passThroughNgwee ?? 0));
  const taxable = Math.max(0, revenue - pass);
  const tax = costs.vatInclusive ? Math.round((taxable * costs.vatPct) / (100 + costs.vatPct)) : 0;
  const processing = Math.round((Math.max(0, i.collectedNgwee) * costs.collectionCostPct) / 100);
  const variable = revenue > 0 ? Math.round(costs.variableCostNgwee) : 0;
  const credit = Math.max(0, Math.round(i.creditFundedNgwee));
  const extra = Math.max(0, Math.round(i.extraCostNgwee ?? 0));
  const eligible = Math.max(0, revenue - pass - tax - processing - variable - credit - extra);
  return { revenueNgwee: revenue, taxNgwee: tax, processingNgwee: processing, variableNgwee: variable, creditFundedNgwee: credit,
    passThroughNgwee: pass, extraCostNgwee: extra, eligibleNgwee: eligible };
}

/* ------------------------------------------------------------ distribution */

export interface ChainMember { uid: string; level: 1 | 2 | 3; actor: Actor; actorUid: string }
export interface Allocation extends ChainMember { rateBps: number; amountNgwee: number; skipped?: string }

/**
 * Share the commission pool among the sponsors of each participant. Each sponsor earns its level rate × contribution,
 * then everything is scaled down pro rata if the total would exceed the pool, capped per transaction, and amounts under
 * the minimum are dropped. A sponsor can appear once per transaction (highest amount kept).
 */
export function distribute(eligibleNgwee: number, members: ChainMember[], rule: CategoryRule, c: Pick<GrowthConfig, "allocationCapPct" | "level2Enabled" | "maxDepth" | "minRewardNgwee" | "maxRewardPerTxNgwee">,
  exclude: Set<string> = new Set()): { poolNgwee: number; allocations: Allocation[] } {
  const pool = Math.floor((eligibleNgwee * c.allocationCapPct) / 100);
  if (!rule.enabled || pool <= 0) return { poolNgwee: Math.max(0, pool), allocations: members.map((m) => ({ ...m, rateBps: 0, amountNgwee: 0, skipped: !rule.enabled ? "category_disabled" : "no_contribution" })) };
  const rate = (lvl: number) => lvl === 1 ? rule.l1Pct : lvl === 2 && c.level2Enabled && c.maxDepth >= 2 ? rule.l2Pct : 0;
  const seen = new Map<string, Allocation>();
  const out: Allocation[] = [];
  for (const m of members) {
    let skipped: string | undefined;
    if (!rule.actors.includes(m.actor)) skipped = "participant_not_eligible";
    else if (exclude.has(m.uid)) skipped = "party_to_transaction";
    else if (m.level > c.maxDepth) skipped = "beyond_max_depth";
    else if (rate(m.level) <= 0) skipped = m.level >= 2 ? "level_disabled" : "rate_zero";
    const raw = skipped ? 0 : Math.floor((eligibleNgwee * rate(m.level)) / 100);
    const a: Allocation = { ...m, rateBps: Math.round(rate(m.level) * 100), amountNgwee: raw, skipped };
    const prev = seen.get(m.uid);
    if (prev && !skipped) { if (raw > prev.amountNgwee) { prev.skipped = "duplicate_sponsor"; prev.amountNgwee = 0; seen.set(m.uid, a); } else { a.skipped = "duplicate_sponsor"; a.amountNgwee = 0; } }
    else if (!skipped) seen.set(m.uid, a);
    out.push(a);
  }
  const total = out.reduce((s, a) => s + a.amountNgwee, 0);
  const cap = Math.min(pool, c.maxRewardPerTxNgwee > 0 ? c.maxRewardPerTxNgwee : pool);
  if (total > cap) {
    let given = 0;
    for (const a of out) { a.amountNgwee = Math.floor((a.amountNgwee * cap) / total); given += a.amountNgwee; }
    if (given > cap) throw new Error("distribution exceeded the pool"); // unreachable: floor never rounds up
  }
  for (const a of out) if (!a.skipped && a.amountNgwee < c.minRewardNgwee) { a.skipped = "below_minimum"; a.amountNgwee = 0; }
  return { poolNgwee: pool, allocations: out };
}

/* ------------------------------------------------------------ qualification */

export type QualState = "registered" | "verification_pending" | "verified" | "active" | "revenue_generating" | "inactive" | "suspended" | "disqualified";

export function qualification(i: { accountStatus?: string | null; msisdnVerified?: boolean; settledTx: number; lastTxAtMs?: number | null; disqualified?: boolean;
  role: GrowthRole; orgStatus?: string | null }, c: Pick<GrowthConfig, "qualification">, nowMs = Date.now()): QualState {
  if (i.disqualified) return "disqualified";
  const st = String(i.accountStatus ?? "").toUpperCase();
  if (["SUSPENDED", "BANNED", "DEACTIVATED", "CLOSED"].includes(st)) return "suspended";
  if (i.role === "RESTAURANT" && i.orgStatus && i.orgStatus !== "active") return i.orgStatus === "suspended" ? "suspended" : "verification_pending";
  if (st.startsWith("PENDING")) return "verification_pending";
  if (st !== "ACTIVE") return "registered";
  const need = Math.max(1, Number(c.qualification[i.role] ?? 1));
  if (i.settledTx <= 0) return "verified";
  if (i.lastTxAtMs && nowMs - i.lastTxAtMs > c.qualification.inactiveDays * 86_400_000) return "inactive";
  return i.settledTx >= need ? "revenue_generating" : "active";
}

/** Does this participant's settled transaction (the n-th, counting it) earn for their sponsors? */
export const generatesCommission = (role: GrowthRole, settledIncludingThis: number, c: Pick<GrowthConfig, "qualification">) =>
  settledIncludingThis >= Math.max(1, Number(c.qualification[role] ?? 1));

/* ------------------------------------------------------------ credit lots */

export interface Lot { id: string; remainingNgwee: number; expiresAtMs: number; restrict?: Category[] | null }

/** Spend credits from the lots that expire first (only lots usable for this category). */
export function consumeLots(lots: Lot[], amountNgwee: number, category: Category, nowMs = Date.now()): { takes: { id: string; amountNgwee: number }[]; total: number } {
  const usable = lots.filter((l) => l.remainingNgwee > 0 && l.expiresAtMs > nowMs && (!l.restrict?.length || l.restrict.includes(category)))
    .sort((a, b) => a.expiresAtMs - b.expiresAtMs || a.id.localeCompare(b.id));
  const takes: { id: string; amountNgwee: number }[] = [];
  let left = Math.max(0, Math.floor(amountNgwee));
  for (const l of usable) { if (left <= 0) break; const t = Math.min(l.remainingNgwee, left); takes.push({ id: l.id, amountNgwee: t }); left -= t; }
  return { takes, total: takes.reduce((s, t) => s + t.amountNgwee, 0) };
}

/** Credits a payer may use on an order: capped by the configured share of the order and by what's available. */
export function redeemable(availableForCategory: number, orderTotalNgwee: number, c: Pick<GrowthConfig, "redemption">, category: Category, wantNgwee?: number): number {
  if (!c.redemption.enabled || !c.redemption.categories[category]) return 0;
  const cap = Math.floor((orderTotalNgwee * c.redemption.maxPctOfOrder) / 100);
  return Math.max(0, Math.min(availableForCategory, cap, orderTotalNgwee, wantNgwee ?? Number.MAX_SAFE_INTEGER));
}

/** A reversal of approved credits: take what's still available, the rest becomes a debt offset against future rewards. */
export function clawback(availableNgwee: number, amountNgwee: number) {
  const fromAvailable = Math.min(Math.max(0, availableNgwee), amountNgwee);
  return { fromAvailable, toDebt: amountNgwee - fromAvailable };
}

/** New approved credits first settle any debt from earlier reversals. */
export function offsetDebt(debtNgwee: number, amountNgwee: number) {
  const offset = Math.min(Math.max(0, debtNgwee), amountNgwee);
  return { offset, credited: amountNgwee - offset };
}

/* ------------------------------------------------------------ tiers, codes, analytics */

export function tierFor(revenueClients: number, contributionNgwee: number, tiers: Tier[]): { name: string; next: Tier | null } {
  const sorted = [...tiers].sort((a, b) => a.minContributionNgwee - b.minContributionNgwee || a.minRevenueClients - b.minRevenueClients);
  let cur = sorted[0] ?? { name: "Starter", minRevenueClients: 0, minContributionNgwee: 0 };
  for (const t of sorted) if (revenueClients >= t.minRevenueClients && contributionNgwee >= t.minContributionNgwee) cur = t;
  const idx = sorted.indexOf(cur);
  return { name: cur.name, next: sorted[idx + 1] ?? null };
}

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O, 1/I
export const normaliseCode = (v: unknown) => String(v ?? "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 16);
export const validCode = (c: string) => /^[A-Z0-9]{6,16}$/.test(c);
export function newCode(rand: (n: number) => number): string {
  let s = "SN"; for (let i = 0; i < 6; i++) s += CODE_ALPHABET[rand(CODE_ALPHABET.length)]; return s;
}

export type Period = "daily" | "weekly" | "monthly" | "quarterly" | "annually";
/** Bucket key for a timestamp (Africa/Lusaka is UTC+2, no DST). */
export function bucket(ms: number, p: Period): string {
  const d = new Date(ms + 2 * 3_600_000);
  const y = d.getUTCFullYear(), m = d.getUTCMonth() + 1, day = d.getUTCDate();
  const pad = (n: number) => String(n).padStart(2, "0");
  switch (p) {
    case "daily": return `${y}-${pad(m)}-${pad(day)}`;
    case "weekly": { const t = new Date(Date.UTC(y, m - 1, day)); const dow = (t.getUTCDay() + 6) % 7; t.setUTCDate(t.getUTCDate() - dow); return `${t.getUTCFullYear()}-W${pad(t.getUTCMonth() + 1)}${pad(t.getUTCDate())}`; }
    case "monthly": return `${y}-${pad(m)}`;
    case "quarterly": return `${y}-Q${Math.ceil(m / 3)}`;
    default: return `${y}`;
  }
}
export const monthKey = (ms: number) => bucket(ms, "monthly");

export function series(points: { atMs: number; value: number }[], p: Period): { key: string; value: number }[] {
  const m = new Map<string, number>();
  for (const x of points) { const k = bucket(x.atMs, p); m.set(k, (m.get(k) ?? 0) + x.value); }
  return [...m.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => ({ key, value }));
}

/** Plain-language reason for each commission status (shown to users). */
export const STATUS_HELP: Record<string, string> = {
  PENDING: "Waiting for the settlement period to end. The order must stay completed with no refund or dispute.",
  HELD_REVIEW: "Held for a routine check before approval (large amount, a dispute, or an account under review).",
  APPROVED: "Approved — the credits are in your rewards wallet.",
  REJECTED: "Not approved after review. You can appeal from Programme Rules.",
  REVERSED: "Reversed because the order was refunded, cancelled or found ineligible.",
  EXPIRED: "The credits from this reward reached their expiry date.",
};

/** Skip reasons, readable. */
export const SKIP_HELP: Record<string, string> = {
  category_disabled: "This kind of transaction doesn't earn rewards right now.",
  no_contribution: "The transaction didn't leave a positive platform contribution, so no rewards were generated.",
  participant_not_eligible: "Rewards for this kind of transaction come from a different participant.",
  party_to_transaction: "You were part of this transaction yourself.",
  beyond_max_depth: "Beyond the network levels that earn.",
  level_disabled: "Second-level rewards aren't switched on.",
  rate_zero: "The rate for this level is zero.",
  duplicate_sponsor: "You already earn from this transaction at another level.",
  below_minimum: "Below the minimum reward.",
  not_qualified: "The member hasn't reached the qualifying activity yet.",
  budget: "The programme budget for this period has been used.",
  user_cap: "You reached the monthly reward limit.",
  sponsor_ineligible: "Your account isn't eligible to earn right now.",
  role_disabled: "The programme for this account type is paused.",
  not_enrolled: "Join the Growth Network (accept the programme rules) to start earning.",
  programme_paused: "New rewards are paused for the whole programme right now.",
};
