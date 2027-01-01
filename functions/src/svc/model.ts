/**
 * Automotive Services Marketplace (Automotive Phase 5) — pure rules. Providers (mechanics, panel beaters, tyre shops,
 * roadside assistance…) list services; customers book workshop, mobile or roadside jobs; the provider quotes (server
 * priced), the customer pays into escrow, the provider keeps a job card, the customer confirms completion, then the
 * money is settled (commission to SeloNaChipa from the commercial policies; the rest to the provider's Selo Ledger).
 */
import { DEFAULT_COMMISSION_PCT } from "../hire/model";

/** Default categories (Super Admin can hide or rename them in config). */
export const SERVICE_CATEGORIES = [
  ["mechanical", "Mechanical repairs"], ["servicing", "Servicing & oil change"], ["diagnostics", "Computer diagnostics"], ["auto_electrical", "Auto electrical"],
  ["panel_beating", "Panel beating"], ["spray_painting", "Spray painting"], ["tyres", "Tyres & puncture repair"], ["alignment", "Wheel alignment & balancing"],
  ["brakes", "Brakes"], ["suspension", "Suspension & steering"], ["exhaust", "Exhaust"], ["aircon", "Air conditioning"], ["battery", "Batteries"],
  ["glass", "Windscreen & glass"], ["upholstery", "Upholstery & trim"], ["car_wash", "Car wash"], ["detailing", "Detailing & valet"], ["locksmith", "Car locksmith & keys"],
  ["towing", "Towing & recovery"], ["roadside", "Roadside assistance"], ["inspection", "Pre-purchase inspection"],
  // Electrification (Phase 6): high-voltage work is only for providers verified as EV-qualified
  ["ev_charger_install", "EV charger installation"], ["ev_maintenance", "EV & hybrid maintenance"],
] as const;
/** Categories that need a verified high-voltage (EV) qualification. */
export const EV_ONLY = ["ev_charger_install", "ev_maintenance"];
export const CATEGORY_IDS = SERVICE_CATEGORIES.map(([id]) => id) as string[];
export const MODES = ["WORKSHOP", "MOBILE", "ROADSIDE"] as const;
export type Mode = (typeof MODES)[number];

export const JOB_STATES = ["REQUESTED", "OPEN_ROADSIDE", "QUOTED", "AWAITING_PAYMENT", "PAID", "IN_PROGRESS", "AWAITING_APPROVAL", "COMPLETED_BY_PROVIDER", "SETTLED", "DISPUTED", "CANCELLED"] as const;
export type JobState = (typeof JOB_STATES)[number];
export const JOB_LABEL: Record<JobState, string> = { REQUESTED: "Waiting for the provider", OPEN_ROADSIDE: "Finding nearby help", QUOTED: "Quotation ready", AWAITING_PAYMENT: "Awaiting payment",
  PAID: "Paid · work can start", IN_PROGRESS: "Work in progress", AWAITING_APPROVAL: "Extra work needs your approval", COMPLETED_BY_PROVIDER: "Done · confirm the work", SETTLED: "Completed",
  DISPUTED: "Under review", CANCELLED: "Cancelled" };
const NEXT: Record<JobState, JobState[]> = {
  REQUESTED: ["QUOTED", "CANCELLED"], OPEN_ROADSIDE: ["REQUESTED", "QUOTED", "CANCELLED"], QUOTED: ["QUOTED", "AWAITING_PAYMENT", "CANCELLED"], AWAITING_PAYMENT: ["PAID", "IN_PROGRESS", "CANCELLED"],
  PAID: ["IN_PROGRESS", "CANCELLED", "DISPUTED"], IN_PROGRESS: ["AWAITING_APPROVAL", "COMPLETED_BY_PROVIDER", "DISPUTED"], AWAITING_APPROVAL: ["AWAITING_PAYMENT", "IN_PROGRESS", "DISPUTED"],
  COMPLETED_BY_PROVIDER: ["SETTLED", "DISPUTED"], SETTLED: [], DISPUTED: ["SETTLED", "CANCELLED"], CANCELLED: [],
};
export const canMoveJob = (a: JobState, b: JobState) => NEXT[a]?.includes(b) ?? false;

/**
 * What SeloNaChipa earns on a car service, taken from the provider's share: nothing until a rate is approved
 * (Automotive → Commission). The partner's and referrer's shares come out of it.
 */
export const SERVICE_COMMISSION_PCT = DEFAULT_COMMISSION_PCT;
/** beforeTax: charged on the price before tax (rates set under Automotive commission). Rates approved earlier are on the price including tax. */
export type CommissionTerms = { fixedMinor: number; pct: number; minMinor: number | null; maxMinor: number | null; beforeTax?: boolean };
export const DEFAULT_SERVICE_COMMISSION: CommissionTerms = { fixedMinor: 0, pct: SERVICE_COMMISSION_PCT, minMinor: null, maxMinor: null };
/**
 * Terms for a new quotation. Extra work on an accepted job keeps that job's terms: those saved with its quotation, or,
 * for a job quoted before terms were saved, the approved policy or no commission.
 */
export function commissionTerms(policy: (CommissionTerms & { id?: string; version?: number }) | null, agreed: { terms?: CommissionTerms | null } | null): CommissionTerms | null {
  const pick = (p: CommissionTerms): CommissionTerms => ({ fixedMinor: p.fixedMinor ?? 0, pct: p.pct ?? 0, minMinor: p.minMinor ?? null, maxMinor: p.maxMinor ?? null, ...(p.beforeTax ? { beforeTax: true } : {}) });
  if (agreed) return agreed.terms ? pick(agreed.terms) : policy ? pick(policy) : null;
  return policy ? pick(policy) : DEFAULT_SERVICE_COMMISSION;
}

export interface SvcLine { kind: "labour" | "parts" | "callout" | "other"; label: string; amountMinor: number }
export interface SvcQuote { lines: SvcLine[]; subtotalMinor: number; taxPct: number; taxMinor: number; totalMinor: number; bookingFeeMinor: number; payableMinor: number;
  commissionPreviewMinor: number; providerNetPreviewMinor: number; commissionTerms: CommissionTerms | null; warrantyDays: number | null; note: string | null }

/**
 * Build a quotation on the server from the provider's lines. A commission set under Automotive commission is on the
 * price before tax; one approved earlier stays on the price including tax.
 */
export function buildSvcQuote(input: any, fee: { fixedMinor: number; pct: number; minMinor: number | null; maxMinor: number | null } | null,
  com: CommissionTerms | null, apply: (p: any, base: number) => number): SvcQuote | string {
  const lines: SvcLine[] = [];
  for (const l of (Array.isArray(input?.lines) ? input.lines : []).slice(0, 30)) {
    const kind = ["labour", "parts", "callout", "other"].includes(l?.kind) ? l.kind : null;
    const amountMinor = Math.round(Number(l?.amountMinor));
    const label = String(l?.label ?? "").trim().slice(0, 80);
    if (!kind || !label || !Number.isFinite(amountMinor) || amountMinor <= 0 || amountMinor > 1e10) return "Check each line: kind, description and amount.";
    lines.push({ kind, label, amountMinor });
  }
  if (!lines.length) return "Add at least one line (labour, parts or call-out).";
  const subtotalMinor = lines.reduce((s, l) => s + l.amountMinor, 0);
  const taxPct = Number(input?.taxPct ?? 0);
  if (!Number.isFinite(taxPct) || taxPct < 0 || taxPct > 50) return "Tax must be between 0% and 50%.";
  const taxMinor = Math.round((subtotalMinor * taxPct) / 100);
  const totalMinor = subtotalMinor + taxMinor;
  const bookingFeeMinor = fee ? apply(fee, totalMinor) : 0;
  const comBase = com?.beforeTax ? subtotalMinor : totalMinor;
  const commissionPreviewMinor = com ? Math.min(comBase, apply(com, comBase)) : 0;
  const wd = input?.warrantyDays == null || input.warrantyDays === "" ? null : Math.round(Number(input.warrantyDays));
  return { lines, subtotalMinor, taxPct: Math.round(taxPct * 100) / 100, taxMinor, totalMinor, bookingFeeMinor, payableMinor: totalMinor + bookingFeeMinor,
    commissionPreviewMinor, providerNetPreviewMinor: totalMinor - commissionPreviewMinor, commissionTerms: com, warrantyDays: wd != null && Number.isFinite(wd) && wd >= 0 && wd <= 3650 ? wd : null,
    note: input?.note ? String(input.note).slice(0, 500) : null };
}

/** Settlement: provider gets (all paid work − commission); booking fee and commission are platform revenue. A dispute can refund part. */
export function settleSvc(paid: { totalMinor: number; bookingFeeMinor: number; commissionMinor: number }, refundMinor = 0) {
  const refund = Math.max(0, Math.min(refundMinor, paid.totalMinor));
  const kept = paid.totalMinor - refund;
  // commission only on what the provider keeps (a refund reduces it proportionally)
  const commission = paid.totalMinor > 0 ? Math.min(kept, Math.round((paid.commissionMinor * kept) / paid.totalMinor)) : 0;
  return { refundMinor: refund, commissionMinor: commission, bookingFeeMinor: paid.bookingFeeMinor, providerMinor: kept - commission,
    check: refund + commission + (kept - commission) + paid.bookingFeeMinor === paid.totalMinor + paid.bookingFeeMinor };
}

/** Roadside: verified roadside providers within reach, nearest first. */
export function nearestProviders(list: { uid: string; gps?: { lat: number; lng: number } | null; radiusKm?: number }[], at: { lat: number; lng: number },
  dist: (a: any, b: any) => number, maxKm = 30, limit = 10) {
  return list.filter((p) => p.gps).map((p) => ({ uid: p.uid, km: Math.round(dist(p.gps, at) * 10) / 10, reach: Math.min(maxKm, p.radiusKm ?? maxKm) }))
    .filter((p) => p.km <= p.reach).sort((a, b) => a.km - b.km).slice(0, limit);
}
