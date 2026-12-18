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

import { MODULES } from "./modules";
import type { Stream } from "./partnerModel";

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
  /*
   * Territory Partner application quoting (all optional: a rule without them prices exactly as before).
   * These live on the same Global Franchise Control Centre rule, so there is one source of truth for subscription pricing.
   */
  /** Business components a partner can subscribe to per territory, each priced separately. */
  components?: BusinessComponent[];
  /** Combined-component discount: % off when at least minComponents components are chosen. */
  componentBundles?: { minComponents: number; discountPct: number }[];
  /** Subscription durations offered (prices above are annual; a duration scales them pro rata, then its discount applies). */
  durations?: DurationOption[];
  /** Partner subscription categories, each with a % adjustment (negative = discount, positive = surcharge). */
  partnerCategories?: PartnerCategory[];
  /** Days a quote stays valid before it must be recalculated (default 14). */
  quoteValidityDays?: number;
  /** Non-refundable application processing fee (minor units), always a separate line from subscription fees. 0 = none. */
  applicationFeeMinor?: number;
  /** Collect the subscription fee with the application (held, refundable if unsuccessful) instead of after approval. */
  collectAtApplication?: boolean;
  /** Only upfront payment of the whole term is supported. */
  paymentFrequency?: "upfront";
  /** Refund terms shown on every quote. */
  refundTerms?: string;
}

export type ComponentPrice = { mode: "fixed"; amount: number } | { mode: "pct_of_territory"; pct: number } | { mode: "by_type"; byType: Partial<Record<TerritoryType, number>> };
/**
 * A business component is a paid right to run, and earn commission on, one or more revenue streams in a territory.
 * Streams covered by no component on the rule come with the territory rights themselves.
 */
export interface BusinessComponent { id: string; label: string; price: ComponentPrice; active: boolean; streams: Stream[] }
/** Every revenue stream a partner can operate and earn on (the commission schedule's streams, plus Real Estate property sales). */
export const ALL_STREAMS: Stream[] = ["marketplace", "restaurant", "restaurant_ops", "delivery", "parcel", "courier", "mobility", "automotive", "advertising", "property"];
/** Streams that come with territory rights alone: those no component on the rule covers (retired components keep theirs). */
export const baseStreams = (components: Pick<BusinessComponent, "streams">[] | undefined) => {
  const sold = new Set((components ?? []).flatMap((c) => c.streams ?? []));
  return ALL_STREAMS.filter((s) => !sold.has(s));
};
/**
 * Streams each territory grants from a set of approved quote lines: the base streams for each approved territory,
 * plus the streams of each approved component line in it.
 */
export function grantsFor(lines: Pick<QuoteLine, "territoryId" | "componentId">[], base: Stream[], streamsByComponent: Record<string, Stream[]>): Record<string, Stream[]> {
  const out: Record<string, Stream[]> = {};
  for (const l of lines) {
    const cur = new Set(out[l.territoryId] ?? []);
    for (const s of l.componentId ? streamsByComponent[l.componentId] ?? [] : base) cur.add(s);
    out[l.territoryId] = ALL_STREAMS.filter((s) => cur.has(s));
  }
  return out;
}
export interface DurationOption { months: number; label: string; discountPct: number }
export interface PartnerCategory { id: string; label: string; adjustmentPct: number }
export const DEFAULT_DURATIONS: DurationOption[] = [{ months: 12, label: "1 year", discountPct: 0 }];
export const DEFAULT_QUOTE_VALIDITY_DAYS = 14;
export const DEFAULT_REFUND_TERMS = "Subscription fees paid with an application are refunded in full if the application, or any territory or business component in it, is not approved. " +
  "The application processing fee is non-refundable. Fees for approved selections are kept only when you proceed with the appointment.";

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
  const ids = new Set<string>();
  for (const c of r.components ?? []) {
    if (!/^[a-z0-9_]{2,30}$/.test(c.id ?? "") || ids.has(c.id)) out.push(`Component id "${c.id}" must be unique, 2–30 lowercase letters, digits or _.`);
    ids.add(c.id);
    if (!String(c.label ?? "").trim()) out.push(`Component ${c.id} needs a name.`);
    const p = c.price as ComponentPrice | undefined;
    if (!p || !["fixed", "pct_of_territory", "by_type"].includes(p.mode)) out.push(`Component ${c.id}: choose how it is priced.`);
    else if (p.mode === "fixed" && !money(p.amount)) out.push(`Component ${c.id}: the fixed price must be a whole amount.`);
    else if (p.mode === "pct_of_territory" && !(Number(p.pct) >= 0 && Number(p.pct) <= 100)) out.push(`Component ${c.id}: the percentage must be 0–100.`);
    else if (p.mode === "by_type" && (!Object.keys(p.byType ?? {}).length || Object.entries(p.byType ?? {}).some(([k, v]) => !TERRITORY_TYPES.includes(k as TerritoryType) || !money(v))))
      out.push(`Component ${c.id}: set a whole price for at least one territory type.`);
  }
  if ((r.components ?? []).length > 20) out.push("At most 20 business components.");
  const owner = new Map<string, string>();
  for (const c of r.components ?? []) {
    if (!Array.isArray(c.streams) || !c.streams.length) out.push(`Component ${c.id}: choose the revenue streams it lets the partner operate and earn on.`);
    for (const st of c.streams ?? []) {
      if (!ALL_STREAMS.includes(st)) out.push(`Component ${c.id}: unknown stream ${st}.`);
      else if (owner.has(st)) out.push(`The ${st} stream is in both ${owner.get(st)} and ${c.id}. Each stream belongs to one component.`);
      else owner.set(st, c.id);
    }
  }
  // The five business modules are components with fixed ids: each must carry exactly its module's streams.
  for (const c of r.components ?? []) {
    const m = MODULES.find((x) => x.id === c.id);
    if (m && ([...(c.streams ?? [])].sort().join() !== [...m.streams].sort().join())) out.push(`The ${m.label} module must cover exactly: ${m.streams.join(", ")}.`);
  }
  if ((r.components ?? []).some((c) => c.id === "restaurant_ops") && !(r.components ?? []).some((c) => c.id === "restaurants"))
    out.push("Restaurant Operations is sold with the Restaurants module: add Restaurants too.");
  for (const b of r.componentBundles ?? []) if (!(Number.isInteger(b.minComponents) && b.minComponents >= 2 && b.discountPct >= 0 && b.discountPct <= 90)) out.push("Component bundle: at least 2 components and 0–90% discount.");
  const months = new Set<number>();
  for (const d of r.durations ?? []) {
    if (!(Number.isInteger(d.months) && d.months >= 1 && d.months <= 60) || months.has(d.months)) out.push("Durations must be unique whole months, 1–60.");
    months.add(d.months);
    if (!(d.discountPct >= 0 && d.discountPct <= 90)) out.push("Duration discount must be 0–90%.");
  }
  const cats = new Set<string>();
  for (const c of r.partnerCategories ?? []) {
    if (!/^[a-z0-9_]{2,30}$/.test(c.id ?? "") || cats.has(c.id)) out.push(`Category id "${c.id}" must be unique, 2–30 lowercase letters, digits or _.`);
    cats.add(c.id);
    if (!String(c.label ?? "").trim()) out.push(`Category ${c.id} needs a name.`);
    if (!(Number(c.adjustmentPct) >= -90 && Number(c.adjustmentPct) <= 100)) out.push(`Category ${c.id}: the adjustment must be −90% to +100%.`);
  }
  if (r.quoteValidityDays != null && !(Number.isInteger(r.quoteValidityDays) && r.quoteValidityDays >= 1 && r.quoteValidityDays <= 90)) out.push("Quotes stay valid 1–90 days.");
  if (r.applicationFeeMinor != null && !money(r.applicationFeeMinor)) out.push("The application processing fee must be a whole amount.");
  if (r.paymentFrequency != null && r.paymentFrequency !== "upfront") out.push("Only upfront payment is supported.");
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

/* ------------------------------------------------------------------ subscription quotes */

/** Split an integer total across weights so the parts sum exactly (largest remainder; works for negative totals). */
export function allocate(total: number, weights: number[]): number[] {
  const sumW = weights.reduce((a, w) => a + Math.max(0, w), 0);
  if (!weights.length) return [];
  if (sumW <= 0) { const out = weights.map(() => 0); out[0] = total; return out; }
  const sign = total < 0 ? -1 : 1, abs = Math.abs(total);
  const raw = weights.map((w) => (abs * Math.max(0, w)) / sumW);
  const out = raw.map(Math.floor);
  let left = abs - out.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => [r - Math.floor(r), i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (let k = 0; left > 0; k = (k + 1) % order.length, left--) out[order[k][1]]++;
  return out.map((x) => x * sign);
}

export type QuoteLine = {
  lineId: string; territoryId: string; territoryName: string; componentId: string | null; componentLabel: string; basis: string; note: string; durationMonths: number;
  /** Applicable fee for the duration, before discounts. */ listAmount: number;
  /** This line's share of every discount and adjustment (negative = discount). */ adjustment: number;
  /** Tax on this line (included in the amount when the country's tax is inclusive). */ tax: number;
  /** What this line costs: listAmount + adjustment (+ tax when exclusive). Lines sum exactly to the quote total. */ total: number;
};
export type SubscriptionQuote = {
  currency: string; ruleId: string; durationMonths: number; durationLabel: string; categoryId: string | null; categoryLabel: string | null; componentIds: string[];
  lines: QuoteLine[]; adjustments: { label: string; amount: number }[]; listTotal: number; adjustmentTotal: number; netTotal: number; taxTotal: number; total: number;
  tax: { mode: TaxConfig["mode"]; ratePct: number; label: string };
  applicationFee: { amount: number; tax: number; total: number; refundable: false } | null;
  collectAtApplication: boolean; payableNow: number; validityDays: number; paymentFrequency: "upfront"; refundTerms: string; problems: string[];
  /** What the selections grant: streams that come with territory rights, the streams of each component, and per territory. */
  baseStreams: Stream[]; streamsByComponent: Record<string, Stream[]>; grantedStreams: Record<string, Stream[]>;
};
export const TERRITORY_RIGHTS = "Territory rights";
export const lineIdOf = (territoryId: string, componentId: string | null) => (componentId ? `${territoryId}~${componentId}` : territoryId);

/**
 * Itemised subscription quote for territories × business components × duration × partner category, priced from the
 * Global Franchise Control Centre rule. Territory prices come from priceTerritories (unchanged). Component prices are
 * per territory. Every discount (territory bundle, component bundle, renewal, promotion, duration) and the category
 * adjustment is applied to the running total in that order, then shared across the lines in proportion to their list
 * amounts, and tax is shared the same way — so each line can be approved, kept or refunded on its own and the lines
 * always add up to the total. With no components, 12 months and no category the total equals priceTerritories.
 */
export function priceSubscription(territories: Territory[], rule: FeeRule | null, opts: { atMs: number; renewal?: boolean; componentIds?: string[]; durationMonths?: number;
  categoryId?: string | null; tax: TaxConfig }): SubscriptionQuote {
  const base = priceTerritories(territories, rule, { atMs: opts.atMs, renewal: opts.renewal });
  const problems = [...base.problems];
  const durations = rule?.durations?.length ? rule.durations : DEFAULT_DURATIONS;
  const dur = durations.find((d) => d.months === (opts.durationMonths ?? (durations.find((x) => x.months === 12) ?? durations[0]).months));
  if (!dur) problems.push("Choose one of the subscription durations offered.");
  const months = dur?.months ?? 12;
  const comps = (rule?.components ?? []).filter((c) => c.active !== false);
  const chosen = [...new Set(opts.componentIds ?? [])];
  const unknown = chosen.filter((id) => !comps.some((c) => c.id === id));
  if (unknown.length) problems.push(`These business components aren't offered: ${unknown.join(", ")}.`);
  const selected = comps.filter((c) => chosen.includes(c.id));
  const cats = rule?.partnerCategories ?? [];
  const cat = opts.categoryId ? cats.find((c) => c.id === opts.categoryId) ?? null : null;
  if (cats.length && !cat) problems.push("Choose your partner subscription category.");
  if (!cats.length && opts.categoryId) problems.push("No partner categories are offered.");
  if (!territories.length) problems.push("Choose at least one territory.");
  const scale = (n: number) => Math.round((n * months) / 12);
  const lines: QuoteLine[] = [];
  base.lines.forEach((bl) => {
    const t = territories.find((x) => x.id === bl.territoryId)!;
    lines.push({ lineId: lineIdOf(bl.territoryId, null), territoryId: bl.territoryId, territoryName: bl.name, componentId: null, componentLabel: TERRITORY_RIGHTS, basis: bl.basis,
      note: bl.note, durationMonths: months, listAmount: scale(bl.amount), adjustment: 0, tax: 0, total: 0 });
    for (const c of selected) {
      let amount = 0, note = "";
      if (bl.basis === "included_in_parent") note = "Included with the parent territory";
      else if (c.price.mode === "fixed") { amount = c.price.amount; note = "Fixed component price"; }
      else if (c.price.mode === "pct_of_territory") { amount = Math.round((bl.amount * c.price.pct) / 100); note = `${c.price.pct}% of the territory fee`; }
      else {
        const v = c.price.byType?.[t.type];
        if (v == null) problems.push(`${c.label} has no price for a ${t.type} territory (${t.name}).`);
        amount = v ?? 0; note = `${t.type} price`;
      }
      lines.push({ lineId: lineIdOf(bl.territoryId, c.id), territoryId: bl.territoryId, territoryName: bl.name, componentId: c.id, componentLabel: c.label, basis: c.price.mode,
        note, durationMonths: months, listAmount: scale(amount), adjustment: 0, tax: 0, total: 0 });
    }
  });
  const listTotal = lines.reduce((a, l) => a + l.listAmount, 0);
  const adjustments: { label: string; amount: number }[] = [];
  let running = listTotal;
  const take = (label: string, pct: number) => { const d = Math.round((running * pct) / 100); if (d !== 0) { adjustments.push({ label, amount: -d }); running -= d; } };
  if (rule) {
    const priced = base.lines.filter((l) => l.amount > 0).length;
    const bundle = [...rule.bundles].filter((b) => priced >= b.minTerritories).sort((a, b) => b.discountPct - a.discountPct)[0];
    if (bundle) take(`Combined territories (${bundle.minTerritories}+) −${bundle.discountPct}%`, bundle.discountPct);
    const cb = [...(rule.componentBundles ?? [])].filter((b) => selected.length >= b.minComponents).sort((a, b) => b.discountPct - a.discountPct)[0];
    if (cb) take(`Combined components (${cb.minComponents}+) −${cb.discountPct}%`, cb.discountPct);
    if (opts.renewal && rule.renewalDiscountPct > 0) take(`Renewal −${rule.renewalDiscountPct}%`, rule.renewalDiscountPct);
    if (rule.promo && opts.atMs >= rule.promo.fromMs && opts.atMs < rule.promo.toMs && rule.promo.pct > 0) take(`${rule.promo.label || "Promotion"} −${rule.promo.pct}%`, rule.promo.pct);
    if (dur && dur.discountPct > 0) take(`${dur.label || `${months} months`} −${dur.discountPct}%`, dur.discountPct);
    if (cat && cat.adjustmentPct) take(`${cat.label} ${cat.adjustmentPct > 0 ? "+" : "−"}${Math.abs(cat.adjustmentPct)}%`, -cat.adjustmentPct);
  }
  const adjustmentTotal = running - listTotal;
  allocate(adjustmentTotal, lines.map((l) => l.listAmount)).forEach((a, i) => { lines[i].adjustment = a; });
  let taxed = { net: running, tax: 0, gross: running };
  try { taxed = applyTax(running, opts.tax); } catch (e) { problems.push((e as Error).message); }
  allocate(taxed.tax, lines.map((l) => l.listAmount + l.adjustment)).forEach((t, i) => {
    lines[i].tax = t; lines[i].total = lines[i].listAmount + lines[i].adjustment + (opts.tax.mode === "exclusive" ? t : 0);
  });
  let applicationFee: SubscriptionQuote["applicationFee"] = null;
  const fee = Number(rule?.applicationFeeMinor ?? 0);
  if (fee > 0) { try { const f = applyTax(fee, opts.tax); applicationFee = { amount: fee, tax: f.tax, total: f.gross, refundable: false }; } catch { /* reported above */ } }
  const collectAtApplication = rule?.collectAtApplication === true;
  return { currency: base.currency, ruleId: base.ruleId, durationMonths: months, durationLabel: dur?.label ?? `${months} months`, categoryId: cat?.id ?? null, categoryLabel: cat?.label ?? null,
    componentIds: selected.map((c) => c.id), lines, adjustments, listTotal, adjustmentTotal, netTotal: taxed.net, taxTotal: taxed.tax, total: taxed.gross,
    tax: { mode: opts.tax.mode, ratePct: opts.tax.ratePct, label: opts.tax.label }, applicationFee, collectAtApplication,
    payableNow: (applicationFee?.total ?? 0) + (collectAtApplication ? taxed.gross : 0), validityDays: rule?.quoteValidityDays ?? DEFAULT_QUOTE_VALIDITY_DAYS,
    paymentFrequency: "upfront", refundTerms: rule?.refundTerms?.trim() || DEFAULT_REFUND_TERMS, problems, ...streamInfo(rule, lines) };
}

function streamInfo(rule: FeeRule | null, lines: QuoteLine[]) {
  const base = baseStreams(rule?.components);
  const streamsByComponent = Object.fromEntries((rule?.components ?? []).map((c) => [c.id, [...(c.streams ?? [])]]));
  return { baseStreams: base, streamsByComponent, grantedStreams: grantsFor(lines, base, streamsByComponent) };
}

export type LineDecision = "approved" | "rejected" | "pending";
/**
 * Per-line decisions for a partial approval. Keys are quote line ids: a territory id (its territory rights) or
 * "{territoryId}~{componentId}". A territory decision applies to its components; a component can only be approved or
 * rejected on its own, and only within an approved territory. Missing decisions default to approved.
 */
export function decideLines(lines: QuoteLine[], raw: unknown) {
  const given = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const ok = (v: unknown): v is LineDecision => v === "approved" || v === "rejected" || v === "pending";
  const decisions: Record<string, LineDecision> = {};
  const territoryIds = [...new Set(lines.map((l) => l.territoryId))];
  for (const t of territoryIds) {
    const td = given[t] ?? "approved";
    if (!ok(td)) throw new Error("Decide each selection as approved, rejected or pending.");
    for (const l of lines.filter((x) => x.territoryId === t)) {
      if (!l.componentId || td !== "approved") { decisions[l.lineId] = td; continue; }
      const cd = given[l.lineId] ?? "approved";
      if (cd !== "approved" && cd !== "rejected") throw new Error("A business component is approved or rejected with its territory.");
      decisions[l.lineId] = cd;
    }
  }
  const of = (d: LineDecision) => lines.filter((l) => decisions[l.lineId] === d);
  const approvedTerritories = territoryIds.filter((t) => decisions[lineIdOf(t, null)] === "approved");
  if (!approvedTerritories.length) throw new Error("Approve at least one territory, or reject the application.");
  return { decisions, approvedLines: of("approved"), approved: of("approved").map((l) => l.lineId), rejected: of("rejected").map((l) => l.lineId), pending: of("pending").map((l) => l.lineId),
    approvedTerritories, pendingTerritories: territoryIds.filter((t) => decisions[lineIdOf(t, null)] === "pending"),
    rejectedTerritories: territoryIds.filter((t) => decisions[lineIdOf(t, null)] === "rejected") };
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
export function nextTerm(expiresMs: number | null, paidAtMs: number, p: SubPolicy = DEFAULT_SUB_POLICY, months = 12): { startMs: number; expiresMs: number } {
  const start = expiresMs != null && paidAtMs < expiresMs + p.graceDays * DAY ? Math.max(expiresMs, 0) : paidAtMs;
  const d = new Date(start); d.setUTCMonth(d.getUTCMonth() + months);
  return { startMs: start, expiresMs: d.getTime() };
}
