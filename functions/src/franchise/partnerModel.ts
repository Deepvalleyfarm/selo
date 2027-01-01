/**
 * Franchise Phases 5–6, pure rules (no Firestore): partner staff roles and permissions, the provisions every
 * franchise agreement must contain, and the territory commission engine (what counts as qualifying revenue, rates,
 * parent override, proportional reversal). Server code in partners.ts and commissions.ts applies these.
 */
import { fillTokens } from "./agreementCountry";

/* ------------------------------------------------------------------ partner staff (spec §9.4, tests 57–58) */

export type PartnerRole = "owner" | "manager" | "finance" | "support" | "field_agent";
export const PARTNER_ROLES: PartnerRole[] = ["owner", "manager", "finance", "support", "field_agent"];
export type PartnerPerm = "view_territories" | "view_performance" | "manage_team" | "view_subscription" | "pay_subscription" | "view_earnings" | "request_payout"
  | "accept_agreement" | "edit_profile" | "export";

const PERMS: Record<PartnerRole, PartnerPerm[]> = {
  owner: ["view_territories", "view_performance", "manage_team", "view_subscription", "pay_subscription", "view_earnings", "request_payout", "accept_agreement", "edit_profile", "export"],
  manager: ["view_territories", "view_performance", "manage_team", "view_subscription", "view_earnings", "edit_profile", "export"],
  finance: ["view_territories", "view_subscription", "pay_subscription", "view_earnings", "request_payout", "export"],
  support: ["view_territories", "view_performance", "edit_profile"],
  field_agent: ["view_territories"],
};
/** Rank orders who may manage whom: you can only add or change someone ranked strictly below you. */
const RANK: Record<PartnerRole, number> = { owner: 4, manager: 3, finance: 2, support: 2, field_agent: 1 };
export const permsOf = (role: string): PartnerPerm[] => PERMS[role as PartnerRole] ?? [];
export const can = (role: string, p: PartnerPerm) => permsOf(role).includes(p);

/** May someone with this role manage (change or remove) someone with that role? Only strictly lower ranks. */
export const canManage = (actorRole: string, targetRole: string) => can(actorRole, "manage_team") && (RANK[targetRole as PartnerRole] ?? 99) < (RANK[actorRole as PartnerRole] ?? 0);

/**
 * May `actor` give `target` this role and these territories? Never a role at or above your own, never a territory you
 * don't hold yourself, never change someone at or above your rank, and never more permissions than you have.
 */
export function staffChangeProblem(actor: { role: string; territoryIds: string[] }, change: { role: string; territoryIds: string[] }, current?: { role: string } | null): string | null {
  if (!PARTNER_ROLES.includes(change.role as PartnerRole)) return "Choose a valid role.";
  if (!can(actor.role, "manage_team")) return "You can't manage the team.";
  const mine = RANK[actor.role as PartnerRole] ?? 0;
  if ((RANK[change.role as PartnerRole] ?? 99) >= mine) return "You can only give a role below your own.";
  if (current && (RANK[current.role as PartnerRole] ?? 99) >= mine) return "You can't change someone at or above your own level.";
  if (permsOf(change.role).some((p) => !permsOf(actor.role).includes(p))) return "That role would have permissions you don't have.";
  const outside = change.territoryIds.filter((t) => !actor.territoryIds.includes(t));
  if (outside.length) return "You can only assign territories you hold yourself.";
  if (!change.territoryIds.length) return "Assign at least one territory.";
  return null;
}


/* ------------------------------------------------------------------ agreement provisions (spec §8.2–8.3, tests 53–56) */

/** Provisions every Territorial Franchise and Platform Operating Agreement must cover before counsel can approve it. */
export const REQUIRED_PROVISIONS: { key: string; title: string }[] = [
  { key: "recruits_on_behalf", title: "The partner recruits and onboards users on behalf of SeloNaChipa" },
  { key: "platform_owns_relationships", title: "Accounts, relationships, data and goodwill stay with SeloNaChipa" },
  { key: "limited_rights", title: "Limited contractual operating and commission rights, not ownership" },
  { key: "service_after_termination", title: "SeloNaChipa may keep serving onboarded users after termination or expiry" },
  { key: "no_diversion", title: "No deleting, diverting, obstructing or transferring users to a competitor" },
  { key: "no_equity", title: "No equity, shares, dividends or permanent claim to platform revenue" },
  { key: "fees_renewal_succession", title: "Franchise fees, renewal, grace, suspension and succession rights" },
  { key: "commission_operating_period", title: "Commission only on qualifying revenue during the authorised operating period" },
  { key: "policy_compliance", title: "Brand, privacy, security, KYC, consumer protection and support policies" },
  { key: "no_binding_authority", title: "The partner can't bind SeloNaChipa to contracts, debts or discounts" },
  { key: "direct_operation_right", title: "SeloNaChipa may operate a territory directly or appoint a successor" },
  { key: "no_permanent_entitlement", title: "Territory assignment isn't permanent ownership" },
  { key: "non_solicitation_24m", title: "24-month post-termination non-solicitation and non-diversion (reviewed by counsel)" },
];
export const PLACEHOLDER = "[Counsel to draft";

/** numbered: false for unnumbered parts (Parties, Background, Definitions, Execution, Schedules); clause numbers count numbered sections only. */
export type TemplateSection = { heading: string; body: string; provisions: string[]; numbered?: boolean };

/** What stops a template from being sent for legal review, or approved. */
export function templateProblems(sections: TemplateSection[]): string[] {
  const out: string[] = [];
  if (!sections.length) out.push("The agreement has no sections.");
  const covered = new Set(sections.flatMap((s) => s?.provisions ?? []));
  for (const p of REQUIRED_PROVISIONS) if (!covered.has(p.key)) out.push(`Missing provision: ${p.title}.`);
  if (sections.some((s) => String(s?.body ?? "").includes(PLACEHOLDER) || String(s?.body ?? "").trim().length < 20)) out.push("Some sections still need counsel's text.");
  return out;
}

/** The outline a new template starts from: one section per required provision, text to be written by counsel. */
export const templateOutline = (): TemplateSection[] => REQUIRED_PROVISIONS.map((p) => ({ heading: p.title, body: `${PLACEHOLDER}: ${p.title.toLowerCase()}.]`, provisions: [p.key] }));

/** Render the exact text the partner accepts (its hash is the acceptance evidence). */
export function renderAgreement(a: { title: string; version: string; legalEntity: string; territories: string[]; sections: TemplateSection[]; subscription: string; commission: string; pilot: boolean;
  refundPromise?: string; vars?: Record<string, string> }) {
  // Country details ({{tokens}}) come from the partner's country; the live schedules can sit where the template puts them.
  const vars = { ...(a.vars ?? {}), subscriptionSchedule: a.subscription, commissionSchedule: a.commission };
  const fill = (t: string) => a.vars || /\{\{(subscription|commission)Schedule\}\}/.test(t) ? fillTokens(t, vars) : t;
  const head = [a.title, `Version ${a.version}`, ...(a.vars?.country ? [`Country of operation: ${a.vars.country}`] : []), `Partner: ${a.legalEntity}`, `Territories: ${a.territories.join(", ")}`,
    ...(a.pilot ? ["PENDING LEGAL REVIEW — pilot agreement.", a.refundPromise ?? ""] : [])].filter(Boolean);
  let n = 0;
  const body = a.sections.map((s) => `${s.numbered === false ? "" : `${++n}. `}${fill(s.heading)}\n${fill(s.body)}`);
  const inline = a.sections.some((s) => /\{\{subscriptionSchedule\}\}/.test(s.body)), inlineC = a.sections.some((s) => /\{\{commissionSchedule\}\}/.test(s.body));
  return [...head, "", ...body, ...(inline ? [] : ["", "Schedule A — Annual subscription", a.subscription]), ...(inlineC ? [] : ["", "Schedule B — Commission", a.commission])].join("\n");
}

/* ------------------------------------------------------------------ commissions (spec §5, tests 59–60, 63) */

/**
 * restaurant = buyer-side fees on restaurant orders; restaurant_ops = the restaurant's own platform fees (it is the payer);
 * automotive = vehicle sale commission and fees, car service commission, and car hire (listing subscriptions, rental commission, booking and cancellation fees); mobility = passenger trip and carpool platform fees.
 */
export type CoreStream = "marketplace" | "restaurant" | "restaurant_ops" | "delivery" | "parcel" | "courier" | "mobility" | "automotive" | "advertising";
/**
 * "property" (Real Estate sale commission) is not a schedule stream: its partner share is set per country in the Real Estate
 * fees (re.share.growth_partner_pct), locked on the sale when the offer was accepted, and passed on the revenue record.
 */
export type Stream = CoreStream | "property";
export const STREAMS: CoreStream[] = ["marketplace", "restaurant", "restaurant_ops", "delivery", "parcel", "courier", "mobility", "automotive", "advertising"];
/**
 * restaurant_ops was split out of restaurant (seller-side restaurant fees). A schedule saved before the split has no
 * restaurant_ops rate and keeps paying it at its restaurant rate, so no partner's earnings change.
 */
const RATE_FALLBACK: Partial<Record<Stream, Stream>> = { restaurant_ops: "restaurant" };
export const rateFor = (rates: Partial<Record<Stream, number>> | undefined, stream: Stream) => {
  const r = rates?.[stream];
  if (r != null && Number.isFinite(Number(r))) return Number(r);
  const f = RATE_FALLBACK[stream];
  return f != null && rates?.[f] != null ? Number(rates[f]) : 0;
};

export interface CommissionSchedule {
  id: string; countryCode: string; effectiveFromMs: number; effectiveToMs: number | null; status: "active" | "retired";
  ratesPct: Record<CoreStream, number> & { property?: number }; // partner share of qualifying revenue, per stream
  /** Referral basis: the share paid to the partner a customer is linked to, per stream. Missing = the territory rate. */
  referralRatesPct?: Partial<Record<Stream, number>>;
  /** When a referral partner wins a line, the territory partner keeps this % of its own territory line (0 = nothing). */
  territoryShareWhenReferredPct?: number;
  deductibleCostPct: number;                  // payment processing and similar, taken off platform revenue first
  parentOverridePct: number;                  // paid to a parent territory's partner from the platform's share, never from the subordinate partner's
  parentOverrideEnabled: boolean;
  holdDays: number;                           // pending until refunds and disputes have had time to happen
  minPayoutNgwee: number; withholdingTaxPct: number;
}
export const DEFAULT_SCHEDULE: Omit<CommissionSchedule, "id" | "effectiveFromMs"> = {
  countryCode: "ZM", effectiveToMs: null, status: "active",
  ratesPct: { marketplace: 20, restaurant: 20, restaurant_ops: 20, delivery: 20, parcel: 20, courier: 20, mobility: 20, automotive: 20, advertising: 20 },
  referralRatesPct: {}, territoryShareWhenReferredPct: 0,
  deductibleCostPct: 0, parentOverridePct: 10, parentOverrideEnabled: true, holdDays: 14, minPayoutNgwee: 10_000, withholdingTaxPct: 0,
};

export function scheduleProblems(s: CommissionSchedule): string[] {
  const out: string[] = [];
  if (!/^[A-Z]{2}$/.test(s.countryCode)) out.push("Choose a country.");
  for (const k of STREAMS) { const r = s.ratesPct[k]; if (!(r >= 0 && r <= 50)) out.push(`${k} rate must be 0–50%.`); }
  if (!(s.deductibleCostPct >= 0 && s.deductibleCostPct <= 30)) out.push("Deductible costs must be 0–30%.");
  if (!(s.parentOverridePct >= 0 && s.parentOverridePct <= 20)) out.push("Parent override must be 0–20%.");
  for (const k of STREAMS) if (s.ratesPct[k] + (s.parentOverrideEnabled ? s.parentOverridePct : 0) > 60) out.push(`${k}: partner share plus override can't exceed 60% of qualifying revenue.`);
  for (const [k, r] of Object.entries(s.referralRatesPct ?? {})) {
    if (![...STREAMS, "property"].includes(k)) out.push(`Unknown referral stream ${k}.`);
    else if (!(Number(r) >= 0 && Number(r) <= 50)) out.push(`${k} referral rate must be 0–50%.`);
    else if (Number(r) + (s.parentOverrideEnabled ? s.parentOverridePct : 0) > 60) out.push(`${k}: referral share plus override can't exceed 60% of qualifying revenue.`);
  }
  const keep = Number(s.territoryShareWhenReferredPct ?? 0);
  if (!(keep >= 0 && keep <= 100)) out.push("The territory partner's share on referred lines must be 0–100% of its territory line.");
  if (!(s.holdDays >= 0 && s.holdDays <= 90)) out.push("Hold period must be 0–90 days.");
  if (!(s.withholdingTaxPct >= 0 && s.withholdingTaxPct <= 40)) out.push("Withholding tax must be 0–40%.");
  if (!(s.minPayoutNgwee >= 0)) out.push("Minimum payout can't be negative.");
  return out;
}
export const scheduleAt = (all: CommissionSchedule[], countryCode: string, atMs: number) =>
  all.filter((s) => s.countryCode === countryCode && s.status === "active" && s.effectiveFromMs <= atMs && (s.effectiveToMs == null || s.effectiveToMs > atMs))
    .sort((a, b) => b.effectiveFromMs - a.effectiveFromMs)[0] ?? null;

/**
 * Split one platformRevenue record into revenue streams. Unknown sources and platform costs (bonuses) earn nothing,
 * insurance premiums are pass-through, and franchise subscriptions never appear in platformRevenue at all.
 */
export function revenueStreams(r: { source?: string; amountNgwee?: number; breakdown?: Record<string, number> }, isRestaurant: boolean): Partial<Record<Stream, number>> {
  const amt = Math.round(Number(r.amountNgwee ?? 0));
  const b = r.breakdown ?? {};
  switch (r.source) {
    case "order_fees": return { [isRestaurant ? "restaurant" : "marketplace"]: amt };
    case "order_collection_fees": return { restaurant_ops: amt };
    case "order_rider_fees": {
      const seller = Math.round(Number(b.seller_platform_fee ?? 0));
      return { [isRestaurant ? "restaurant_ops" : "marketplace"]: seller, delivery: amt - seller };
    }
    case "trip_fees": case "carpool_fees": return { mobility: amt };
    case "vehicle_sales": case "service_commission": return { automotive: amt };
    // Car hire (Automotive module): listing subscription per vehicle, rental commission, booking fee, cancellation fee.
    case "vehicle_subscription": case "rental_commission": case "booking_fee": return { automotive: amt };
    case "cancellation": return (r as any).rentalId ? { automotive: amt } : {};
    case "property_rental_commission": case "property_service_commission": return { property: amt };
    case "parcel_fees": return { parcel: amt - Math.round(Number(b.insurance ?? 0)) };
    case "linehaul_margin": return { courier: amt };
    case "boost": case "feed_story": return { advertising: amt };
    case "property_sales": return { property: amt };
    default: return {};
  }
}

/**
 * Car services: every partner line together (territory, referral and parent override) fits in what is left of the
 * platform's commission after the most the Growth referrers can earn on it, so the shares never add up to more than it.
 */
export function capShares<T extends { amountNgwee: number }>(lines: T[], maxNgwee: number): T[] {
  const sum = lines.reduce((a, l) => a + l.amountNgwee, 0), max = Math.max(0, Math.floor(maxNgwee));
  return sum <= max ? lines : lines.map((l) => ({ ...l, amountNgwee: Math.floor((l.amountNgwee * max) / sum) })).filter((l) => l.amountNgwee > 0);
}

export type CommissionLine = { kind: "territory" | "parent_override"; stream: Stream; orgId: string; territoryId: string; qualifyingNgwee: number; ratePct: number; amountNgwee: number };

/**
 * Commission for one positive revenue record: qualifying = platform revenue − deductible costs (never below 0);
 * the operating partner earns its stream rate; a different partner running the parent territory may earn the
 * override, paid by the platform. Nothing for a platform-managed territory or a partner without operating access.
 */
/** Operator of a territory for commissions. `streams` = the revenue streams its subscription covers there (null = all, e.g. no components). */
export type Operator = { orgId: string | null; territoryId: string; hasAccess: boolean; streams?: Stream[] | null };
/** Does this operator's subscription cover this stream in the territory? */
export const coversStream = (op: Operator | null | undefined, stream: Stream) => !!op && (op.streams == null || legacyStreams(op.streams).includes(stream));
/**
 * Granted-stream lists saved before restaurant_ops, mobility and automotive existed: restaurant rights then included the
 * restaurant's own fees, and the two new streams were not sold separately, so they came with territory rights.
 */
export function legacyStreams(list: Stream[]): Stream[] {
  if (list.includes("restaurant_ops") || list.includes("mobility") || list.includes("automotive")) return list;
  const out = [...list];
  if (list.includes("restaurant")) out.push("restaurant_ops");
  if (list.includes("marketplace")) out.push("mobility", "automotive");
  return out;
}

export function commissionLines(streams: Partial<Record<Stream, number>>, s: CommissionSchedule, op: Operator, parent: Operator | null): CommissionLine[] {
  const out: CommissionLine[] = [];
  for (const [stream, rev] of Object.entries(streams) as [Stream, number][]) {
    if (!(rev > 0)) continue;
    const q = Math.max(0, Math.floor(rev * (100 - s.deductibleCostPct) / 100));
    const rate = rateFor(s.ratesPct, stream);
    // Per business component: a partner earns only on streams its subscription covers in that territory.
    if (op.orgId && op.hasAccess && coversStream(op, stream) && rate > 0)
      out.push({ kind: "territory", stream, orgId: op.orgId, territoryId: op.territoryId, qualifyingNgwee: q, ratePct: rate, amountNgwee: Math.floor(q * rate / 100) });
    // Property commission is split exactly as published (platform / partner / buyer's referrer), so no parent override comes out of it.
    if (stream !== "property" && s.parentOverrideEnabled && s.parentOverridePct > 0 && parent?.orgId && parent.hasAccess && coversStream(parent, stream) && parent.orgId !== op.orgId)
      out.push({ kind: "parent_override", stream, orgId: parent.orgId, territoryId: parent.territoryId, qualifyingNgwee: q, ratePct: s.parentOverridePct, amountNgwee: Math.floor(q * s.parentOverridePct / 100) });
  }
  return out.filter((l) => l.amountNgwee > 0);
}

/**
 * Reverse part of an earned commission: the refunded share of the original revenue, rounded so that the total
 * reversed never exceeds what was earned (several partial refunds can never reverse more than 100%).
 */
export function reversalAmount(earnedNgwee: number, alreadyReversedNgwee: number, fraction: number) {
  const f = Math.max(0, Math.min(1, fraction));
  const target = f >= 1 ? earnedNgwee : Math.round(earnedNgwee * f);
  return Math.max(0, Math.min(target, earnedNgwee - alreadyReversedNgwee));
}

/** Most specific territory first: zone, city, province, country (a subordinate inside its parent). */
const DEPTH: Record<string, number> = { zone: 4, city: 3, province: 2, country: 1, custom: 3 };
export function territoryFor<T extends { id: string; type: string; areaIds: string[]; status: string; parentTerritoryId?: string | null }>(chain: string[], territories: T[]): T | null {
  const hits = territories.filter((t) => t.status === "active" && t.areaIds.some((k) => chain.includes(k)));
  if (!hits.length) return null;
  const specificity = (t: T) => Math.max(...t.areaIds.filter((k) => chain.includes(k)).map((k) => DEPTH[k.split(":")[0]] ?? 0));
  return hits.sort((a, b) => specificity(b) - specificity(a) || (b.parentTerritoryId ? 1 : 0) - (a.parentTerritoryId ? 1 : 0))[0];
}
