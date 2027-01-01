/**
 * Partner onboarding (GFCC) — pure rules, no Firestore. Unit-tested in test/partnerOnboarding.test.ts.
 *
 *  - Business modules: what a partner may operate and earn on. Each module is a fee-rule business component with a fixed
 *    id and fixed revenue streams, so module fees are set per country in the GFCC fee rule (dashboard), and quotes,
 *    invoices, partial approval and refunds work exactly as they do for any component.
 *  - Partner referral codes, links and QR codes ("P" + country + 6 characters, e.g. PZM7KQ3XD).
 *  - Attribution of a new customer to a partner: first touch at account creation, then permanent.
 *  - Referral commission lines and their precedence over territory lines (one partner share per revenue line).
 */
import type { CommissionLine, CommissionSchedule, Stream } from "./partnerModel";
import { rateFor } from "./partnerModel";

/* ------------------------------------------------------------------ modules */

export type ModuleId = "restaurants" | "restaurant_ops" | "logistics" | "automotive" | "real_estate";
export interface ModuleDef { id: ModuleId; label: string; streams: Stream[]; requires?: ModuleId; summary: string }
export const MODULES: ModuleDef[] = [
  { id: "restaurants", label: "Restaurants", streams: ["restaurant"], summary: "Recruit and support restaurants and diners. Earns on buyer-side fees of restaurant orders." },
  { id: "restaurant_ops", label: "Restaurant Operations", streams: ["restaurant_ops"], requires: "restaurants",
    summary: "Run restaurants on the restaurant system (menu, kitchen, staff). Earns on the restaurants' own platform fees." },
  { id: "logistics", label: "Logistics", streams: ["delivery", "parcel", "courier", "mobility"],
    summary: "Recruit riders, drivers, couriers and shippers. Earns on delivery, parcel, courier and passenger trip fees." },
  { id: "automotive", label: "Automotive", streams: ["automotive"], summary: "Recruit car dealers, sellers and car hire companies. Earns on vehicle sale commission and fees, car hire listing fees and rental commission." },
  { id: "real_estate", label: "Real Estate", streams: ["property"], summary: "Recruit agents and property sellers. Earns on property commission where Real Estate payments are on." },
];
export const MODULE_IDS = MODULES.map((m) => m.id);
export const isModuleId = (v: unknown): v is ModuleId => MODULE_IDS.includes(v as ModuleId);
export const moduleById = (id: string) => MODULES.find((m) => m.id === id) ?? null;
/** Which module a stream belongs to (null = it comes with territory rights: marketplace, advertising). */
export const moduleOfStream = (s: Stream): ModuleId | null => MODULES.find((m) => m.streams.includes(s))?.id ?? null;

/** Problems with a set of modules chosen for one partner. */
export function moduleProblems(ids: unknown): string[] {
  const list = Array.isArray(ids) ? [...new Set(ids.map(String))] : [];
  const out: string[] = [];
  if (!list.length) out.push("Choose at least one business module.");
  for (const id of list) if (!isModuleId(id)) out.push(`Unknown business module ${id}.`);
  for (const m of MODULES) if (m.requires && list.includes(m.id) && !list.includes(m.requires)) out.push(`${m.label} needs the ${moduleById(m.requires)!.label} module too.`);
  return out;
}

/** The fee-rule component for each module, priced at 0 until finance sets the fee (the dashboard preset). */
export const moduleComponents = () => MODULES.map((m) => ({ id: m.id, label: m.label, price: { mode: "fixed" as const, amount: 0 }, active: true, streams: [...m.streams] }));

/** Modules a set of granted quote lines (territory~component ids) gives the partner. */
export function modulesFromLineIds(lineIds: string[]): ModuleId[] {
  const ids = new Set(lineIds.map((l) => l.split("~")[1]).filter(isModuleId));
  return MODULE_IDS.filter((m) => ids.has(m));
}

/* ------------------------------------------------------------------ codes */

const ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"; // no 0/O, 1/I/L
export const normalisePartnerCode = (v: unknown) => String(v ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 16);
const BODY = `[${ALPHABET}]{6}`;
export const PARTNER_CODE = new RegExp(`^P([A-Z]{2})(${BODY})([${ALPHABET}]{2})?$`);
export const isPartnerCode = (v: unknown) => PARTNER_CODE.test(normalisePartnerCode(v));
/** PZM7KQ3XD → { countryCode: "ZM", base: "PZM7KQ3XD", staffSuffix: null }; with a 2-character staff suffix, the base is the partner's code. */
export function parsePartnerCode(v: unknown): { code: string; base: string; countryCode: string; staffSuffix: string | null } | null {
  const c = normalisePartnerCode(v);
  const m = PARTNER_CODE.exec(c);
  return m ? { code: c, base: `P${m[1]}${m[2]}`, countryCode: m[1], staffSuffix: m[3] ?? null } : null;
}
export function newPartnerCode(countryCode: string, rand: (n: number) => number): string {
  let s = `P${countryCode.toUpperCase()}`;
  for (let i = 0; i < 6; i++) s += ALPHABET[rand(ALPHABET.length)];
  return s;
}
export function newStaffSuffix(rand: (n: number) => number) { return ALPHABET[rand(ALPHABET.length)] + ALPHABET[rand(ALPHABET.length)]; }
/** For people: PZM-7KQ3XD, or PZM-7KQ3XD-A4 for a field agent. */
export const formatPartnerCode = (code: string) => { const p = parsePartnerCode(code); return p ? `${p.base.slice(0, 3)}-${p.base.slice(3)}${p.staffSuffix ? `-${p.staffSuffix}` : ""}` : code; };
export const partnerLink = (host: string, code: string) => `https://${host}/p/${normalisePartnerCode(code)}`;

/* ------------------------------------------------------------------ programme settings (per country) */

export type OrphanPolicy = "platform" | "territory_partner";
export interface ProgrammeSettings {
  /** Partners may verify (KYC), suspend and reactivate the customers linked to them. Off until a Super Admin switches it on. */
  partnerManageEnabled: boolean;
  /** Customers can be linked to partners at sign-up. Off until a Super Admin switches it on for the country. */
  attributionEnabled: boolean;
  /** Linked customers' transactions earn referral commission. Off until switched on. */
  commissionEnabled: boolean;
  /** Customers of a partner that leaves with no successor: stay with the platform, or move to the next partner of their territory. */
  orphanPolicy: OrphanPolicy;
  /** A customer who signed up without a code can add one within this many hours (and before their first transaction). */
  lateClaimHours: number;
  /** A link opened before sign-up counts for this many days. */
  linkWindowDays: number;
  /** A rotated code keeps working this many days. */
  rotationGraceDays: number;
}
export const DEFAULT_PROGRAMME: ProgrammeSettings = { partnerManageEnabled: false, attributionEnabled: false, commissionEnabled: false, orphanPolicy: "platform", lateClaimHours: 72, linkWindowDays: 7, rotationGraceDays: 30 };
export function readProgramme(d: any): ProgrammeSettings {
  const n = (v: unknown, dflt: number) => (v == null || v === "" || !Number.isFinite(Number(v)) ? dflt : Math.round(Number(v)));
  return { partnerManageEnabled: d?.partnerManageEnabled === true, attributionEnabled: d?.attributionEnabled === true, commissionEnabled: d?.commissionEnabled === true,
    orphanPolicy: d?.orphanPolicy === "territory_partner" ? "territory_partner" : "platform", lateClaimHours: n(d?.lateClaimHours, DEFAULT_PROGRAMME.lateClaimHours),
    linkWindowDays: n(d?.linkWindowDays, DEFAULT_PROGRAMME.linkWindowDays), rotationGraceDays: n(d?.rotationGraceDays, DEFAULT_PROGRAMME.rotationGraceDays) };
}
export function programmeProblems(p: ProgrammeSettings): string[] {
  const out: string[] = [];
  if (p.commissionEnabled && !p.attributionEnabled) out.push("Switch on attribution before referral commission.");
  if (p.partnerManageEnabled && !p.attributionEnabled) out.push("Switch on attribution before letting partners manage their customers.");
  if (!(p.lateClaimHours >= 0 && p.lateClaimHours <= 720)) out.push("Late code entry is 0–720 hours.");
  if (!(p.linkWindowDays >= 1 && p.linkWindowDays <= 30)) out.push("A link counts for 1–30 days.");
  if (!(p.rotationGraceDays >= 0 && p.rotationGraceDays <= 90)) out.push("A rotated code keeps working 0–90 days.");
  return out;
}

/* ------------------------------------------------------------------ attribution at sign-up */

export type PartnerState = { orgId: string; status: string; countryCode: string; name: string; memberUids: string[]; ownerMsisdn?: string | null; ownerIdNumber?: string | null; wallet?: string | null };
export type CodeRecord = { code: string; orgId: string; staffUid: string | null; status: "active" | "retiring" | "retired"; validUntilMs?: number | null };
export type Customer = { uid: string; countryCode: string; msisdn: string | null; idNumber: string | null; wallet: string | null };
export type Signal = { kind: "code" | "link"; code: string; atMs: number };
export type AttributionDecision =
  | { linked: true; orgId: string; code: string; staffUid: string | null; method: "code" | "link"; status: "active" | "review"; reviewReason: string | null; ignored: { code: string; reason: string }[] }
  | { linked: false; reason: string; ignored: { code: string; reason: string }[] };

/** Why a code can't link this customer now (null = it can). */
export function codeProblem(code: CodeRecord | null, partner: PartnerState | null, c: Customer, nowMs: number): string | null {
  if (!code) return "unknown_code";
  if (code.status === "retired" || (code.status === "retiring" && !(Number(code.validUntilMs) > nowMs))) return "code_retired";
  if (!partner || partner.status !== "active") return "partner_not_active";
  if (partner.countryCode !== c.countryCode) return "other_country";
  if (partner.memberUids.includes(c.uid)) return "self_referral";
  if ((c.msisdn && c.msisdn === partner.ownerMsisdn) || (c.idNumber && c.idNumber === partner.ownerIdNumber)) return "self_referral";
  return null;
}

/**
 * Who a new account is linked to. A code typed or scanned during sign-up beats a link opened earlier; among links, the
 * most recent one inside the window counts. A code that can't link is ignored (with its reason) and the next signal is
 * tried; no valid signal means no partner. A shared wallet with the partner's owner links the customer for review only.
 */
export function decideAttribution(signals: Signal[], lookup: (code: string) => { code: CodeRecord | null; partner: PartnerState | null }, c: Customer,
  nowMs: number, linkWindowDays: number): AttributionDecision {
  const ignored: { code: string; reason: string }[] = [];
  const typed = signals.filter((s) => s.kind === "code");
  const links = signals.filter((s) => s.kind === "link").sort((a, b) => b.atMs - a.atMs);
  const ordered = [...typed, ...links];
  for (const s of ordered) {
    if (s.kind === "link" && nowMs - s.atMs > linkWindowDays * 86_400_000) { ignored.push({ code: s.code, reason: "link_expired" }); continue; }
    const { code, partner } = lookup(s.code);
    const why = codeProblem(code, partner, c, nowMs);
    if (why) { ignored.push({ code: s.code, reason: why }); continue; }
    const shared = !!(c.wallet && partner!.wallet && c.wallet === partner!.wallet);
    return { linked: true, orgId: partner!.orgId, code: code!.code, staffUid: code!.staffUid, method: s.kind, status: shared ? "review" : "active",
      reviewReason: shared ? "shared_wallet_with_partner" : null, ignored };
  }
  return { linked: false, reason: ordered.length ? "no_valid_signal" : "no_signal", ignored };
}

/** May a customer who signed up without a partner add a code now? */
export function lateClaimProblem(o: { createdMs: number; nowMs: number; hours: number; alreadyLinked: boolean; hasTransaction: boolean }): string | null {
  if (o.alreadyLinked) return "You're already connected to a partner.";
  if (o.hasTransaction) return "A partner code can only be added before your first transaction.";
  if (o.nowMs - o.createdMs > o.hours * 3_600_000) return `A partner code can only be added within ${o.hours} hours of signing up.`;
  return null;
}

/* ------------------------------------------------------------------ referral commission */

export type PayerRole = "buyer" | "seller" | "rider" | "sender" | "passenger" | "driver";
/**
 * Who pays each stream of a revenue record. The fee goes to the partner of the customer who pays it (seller-side fees to
 * the seller's partner, buyer-side fees to the buyer's partner, the platform's cut of a rider's or driver's fare to theirs).
 */
export function payerOf(source: string | undefined, stream: Stream): PayerRole | null {
  switch (source) {
    case "order_fees": return "buyer";
    case "order_rider_fees": return stream === "delivery" ? "rider" : "seller";
    case "order_collection_fees": return "seller";
    case "parcel_fees": return "rider";
    case "linehaul_margin": return "sender";
    case "trip_fees": case "carpool_fees": return "driver";
    // Car hire: the operator pays the listing subscription and the rental commission; the renter pays the booking and cancellation fees.
    case "vehicle_subscription": case "rental_commission": return "seller";
    case "booking_fee": case "cancellation": return "buyer";
    case "service_commission": case "vehicle_sales": case "property_sales": case "property_rental_commission": case "property_service_commission": return "seller";
    case "boost": case "feed_story": return "seller";
    default: return null;
  }
}

export type Link = { orgId: string; status: "active" | "review" | "unassigned"; sinceMs: number };
export type ReferralPartner = { orgId: string; active: boolean; countryCode: string; streams: Stream[] | null };
export type ReferralLine = { kind: "referral"; stream: Stream; orgId: string; territoryId: string | null; customerUid: string; payer: PayerRole; qualifyingNgwee: number; ratePct: number; amountNgwee: number };

/** Referral lines for one positive revenue record: one per stream whose payer is linked to an active partner holding that stream. */
export function referralLines(o: { source?: string; streams: Partial<Record<Stream, number>>; parties: Partial<Record<PayerRole, string | null>>; countryCode: string;
  schedule: CommissionSchedule; links: Record<string, Link | null>; partners: Record<string, ReferralPartner | null>; atMs: number; propertySharePct?: number | null }): ReferralLine[] {
  const out: ReferralLine[] = [];
  for (const [stream, rev] of Object.entries(o.streams) as [Stream, number][]) {
    if (!(rev > 0)) continue;
    const role = payerOf(o.source, stream);
    const uid = role ? o.parties[role] : null;
    const link = uid ? o.links[uid] : null;
    if (!uid || !link || link.status !== "active" || link.sinceMs > o.atMs) continue;
    const p = o.partners[link.orgId];
    if (!p || !p.active || p.countryCode !== o.countryCode || (p.streams && !p.streams.includes(stream))) continue;
    const isSale = stream === "property" && o.source === "property_sales";
    const rate = isSale ? Math.max(0, Math.min(100, Number(o.propertySharePct ?? 0)))
      : o.schedule.referralRatesPct?.[stream] != null ? Number(o.schedule.referralRatesPct[stream]) : rateFor(o.schedule.ratesPct, stream);
    const q = isSale ? Math.max(0, Math.floor(rev)) : Math.max(0, Math.floor(rev * (100 - o.schedule.deductibleCostPct) / 100));
    const amount = Math.floor(q * rate / 100);
    if (amount > 0) out.push({ kind: "referral", stream, orgId: link.orgId, territoryId: null, customerUid: uid, payer: role!, qualifyingNgwee: q, ratePct: rate, amountNgwee: amount });
  }
  return out;
}

export type TerritoryLine = CommissionLine & { reducedFromNgwee?: number; reducedForOrgId?: string };
/**
 * One partner share per revenue line: where a referral line exists for a stream, the territory line for that stream is
 * dropped (same partner, or keepPct = 0) or cut to keepPct% of itself. Parent overrides are untouched.
 */
export function applyPrecedence(territory: CommissionLine[], referral: ReferralLine[], keepPct: number): TerritoryLine[] {
  const keep = Math.max(0, Math.min(100, Number(keepPct) || 0));
  const out: TerritoryLine[] = [];
  for (const l of territory) {
    const r = l.kind === "territory" ? referral.find((x) => x.stream === l.stream) : null;
    if (!r) { out.push(l); continue; }
    if (r.orgId === l.orgId || keep <= 0) continue;
    const amt = Math.floor(l.amountNgwee * keep / 100);
    if (amt > 0) out.push({ ...l, ratePct: Math.round(l.ratePct * keep) / 100, amountNgwee: amt, reducedFromNgwee: l.amountNgwee, reducedForOrgId: r.orgId });
  }
  return out;
}

/* ------------------------------------------------------------------ dashboard privacy */

/** +260971234567 → •••••••••567 (partners never see full numbers). */
export const maskPhone = (m: string | null | undefined) => (m ? `${"•".repeat(Math.max(0, m.length - 3))}${m.slice(-3)}` : "");
