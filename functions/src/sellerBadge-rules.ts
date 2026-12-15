/**
 * Blue tick (paid Verified Seller badge): pure rules, no I/O, unit-tested in test/sellerBadge.test.ts.
 *
 * A seller pays a configurable, non-refundable annual fee and submits enhanced KYC. The back office vets it (1–7 days);
 * only an approval switches the tick on, for `validityDays` from approval. Rejection keeps the fee. A request for more
 * information lets the seller resubmit in the same paid cycle without paying again.
 */

export type BadgeStatus = "DRAFT" | "PAYMENT_PENDING" | "PAYMENT_FAILED" | "IN_REVIEW" | "INFO_REQUIRED" | "APPROVED" | "REJECTED" | "REVOKED";
export type Entity = "INDIVIDUAL" | "BUSINESS";

export type BadgeCountry = { open: boolean; feeMinor: number; validityDays: number; reviewDaysMin: number; reviewDaysMax: number };
export const BADGE_DEFAULTS: BadgeCountry = { open: false, feeMinor: 0, validityDays: 365, reviewDaysMin: 1, reviewDaysMax: 7 };

export const DAY = 86_400_000;
export const RENEW_WINDOW_DAYS = 30;
export const REMINDER_DAYS = [30, 7, 1] as const;

export function countryBadge(cfg: Record<string, any> | undefined, cc: string): BadgeCountry {
  const c = cfg?.countries?.[cc] ?? {};
  const n = (v: unknown, d: number) => (Number.isFinite(Number(v)) ? Number(v) : d);
  return {
    open: c.open === true && n(c.feeMinor, 0) > 0, // never open without a fee set by a Super Admin
    feeMinor: Math.max(0, Math.round(n(c.feeMinor, 0))),
    validityDays: Math.min(730, Math.max(30, Math.round(n(c.validityDays, BADGE_DEFAULTS.validityDays)))),
    reviewDaysMin: Math.max(1, Math.round(n(c.reviewDaysMin, BADGE_DEFAULTS.reviewDaysMin))),
    reviewDaysMax: Math.min(30, Math.max(1, Math.round(n(c.reviewDaysMax, BADGE_DEFAULTS.reviewDaysMax)))),
  };
}

export function configProblems(c: Partial<BadgeCountry>): string[] {
  const p: string[] = [];
  if (c.open && !(Number(c.feeMinor) > 0)) p.push("Set an annual fee above zero before opening the blue tick.");
  if (c.feeMinor != null && (!Number.isInteger(Number(c.feeMinor)) || Number(c.feeMinor) < 0)) p.push("The fee must be a whole amount in minor units (e.g. ngwee).");
  if (c.validityDays != null && (Number(c.validityDays) < 30 || Number(c.validityDays) > 730)) p.push("Validity must be between 30 and 730 days.");
  if (c.reviewDaysMax != null && (Number(c.reviewDaysMax) < 1 || Number(c.reviewDaysMax) > 30)) p.push("Vetting time must be between 1 and 30 days.");
  if (c.reviewDaysMin != null && c.reviewDaysMax != null && Number(c.reviewDaysMin) > Number(c.reviewDaysMax)) p.push("Minimum vetting time can't be longer than the maximum.");
  return p;
}

/** Is the tick showing right now? `legacyKyc` covers countries where the paid tick hasn't opened yet (old NRC/TPIN tick). */
export function tickOn(u: { blueTick?: { untilMs?: number } | null; kycStatus?: string } | undefined, programmeOpen: boolean, nowMs: number): boolean {
  if (!u) return false;
  if (Number(u.blueTick?.untilMs ?? 0) > nowMs) return true;
  return !programmeOpen && u.kycStatus === "VERIFIED";
}

export type TickState = { state: "NONE" | "ACTIVE" | "EXPIRING" | "EXPIRED"; untilMs: number | null; daysLeft: number };
export function tickState(untilMs: number | null | undefined, nowMs: number): TickState {
  const u = Number(untilMs ?? 0);
  if (!u) return { state: "NONE", untilMs: null, daysLeft: 0 };
  if (u <= nowMs) return { state: "EXPIRED", untilMs: u, daysLeft: 0 };
  const daysLeft = Math.ceil((u - nowMs) / DAY);
  return { state: daysLeft <= RENEW_WINDOW_DAYS ? "EXPIRING" : "ACTIVE", untilMs: u, daysLeft };
}

/** Approval extends from the later of now and the current expiry, so renewing early never loses days. */
export const extendTick = (curUntilMs: number | null | undefined, nowMs: number, validityDays: number) => Math.max(nowMs, Number(curUntilMs ?? 0)) + validityDays * DAY;

/** Can the seller edit their application and (re)submit? A live tick can only be renewed inside the renewal window. */
export function canEdit(status: BadgeStatus | undefined, tickUntilMs: number | null | undefined, nowMs: number): { ok: boolean; why?: string } {
  if (!status || ["DRAFT", "PAYMENT_FAILED", "INFO_REQUIRED", "REJECTED", "REVOKED"].includes(status)) return { ok: true };
  if (status === "PAYMENT_PENDING") return { ok: false, why: "A payment is waiting for your approval on your phone." };
  if (status === "IN_REVIEW") return { ok: false, why: "Your application is being vetted. This takes 1 to 7 days." };
  if (status === "APPROVED") {
    const t = tickState(tickUntilMs, nowMs);
    return t.state === "ACTIVE" ? { ok: false, why: `Your blue tick is active for ${t.daysLeft} more days. You can renew in the last ${RENEW_WINDOW_DAYS} days.` } : { ok: true };
  }
  return { ok: false, why: "This application can't be changed now." };
}

export type BadgeDocs = { idFront?: string; idBack?: string; selfie?: string; proofOfAddress?: string; businessLicence?: string; certificate?: string; registration?: string };
export type Director = { name: string; idNumber?: string; idDoc?: string };
export type Application = {
  entity?: Entity; legalName?: string; tradingName?: string; idType?: string; idNumber?: string; dateOfBirth?: string; tpin?: string;
  registrationNumber?: string; physicalAddress?: string; town?: string; email?: string;
  directors?: Director[]; licenceNotApplicable?: boolean; licenceType?: string; docs?: BadgeDocs;
};

/** What's still missing before the seller can pay and submit. Labels are shown to the seller as-is. */
export function missingItems(a: Application): string[] {
  const m: string[] = [];
  const d = a.docs ?? {};
  const has = (s?: string) => !!s && String(s).trim().length > 0;
  if (a.entity !== "INDIVIDUAL" && a.entity !== "BUSINESS") m.push("whether you sell as an individual or a registered business");
  if (!has(a.legalName) || String(a.legalName).trim().length < 3) m.push(a.entity === "BUSINESS" ? "registered business name" : "full legal name");
  if (!has(a.idNumber)) m.push("ID number (NRC or passport)");
  if (!has(a.physicalAddress)) m.push("physical address");
  if (!has(a.town)) m.push("town");
  if (!has(d.idFront)) m.push("copy of your ID (front)");
  if (!has(d.selfie)) m.push("selfie holding your ID");
  if (!has(d.proofOfAddress)) m.push("proof of address (utility bill, lease or bank statement, last 3 months)");
  if (a.entity === "BUSINESS") {
    if (!has(a.registrationNumber)) m.push("business registration number");
    if (!has(d.registration)) m.push("certificate of registration");
    const dirs = (a.directors ?? []).filter((x) => has(x.name));
    if (!dirs.length) m.push("names of the directors");
    if (dirs.some((x) => !has(x.idDoc))) m.push("a copy of each director's ID");
  }
  if (!a.licenceNotApplicable && !has(d.businessLicence) && !has(d.certificate)) m.push("business licence or certification (or tick \"not applicable\")");
  return m;
}

export function reviewDueBy(paidAtMs: number, c: BadgeCountry) { return paidAtMs + c.reviewDaysMax * DAY; }

/** Which reminder (30/7/1 days before expiry) is due and not yet sent. */
export function reminderDue(untilMs: number, nowMs: number, sent: number[] = []): number | null {
  const left = (untilMs - nowMs) / DAY;
  if (left <= 0) return null;
  for (const d of [...REMINDER_DAYS].sort((a, b) => a - b)) if (left <= d && !sent.includes(d)) return d;
  return null;
}

export const STATUS_LABEL: Record<BadgeStatus, string> = {
  DRAFT: "Not submitted", PAYMENT_PENDING: "Waiting for your payment", PAYMENT_FAILED: "Payment didn't go through", IN_REVIEW: "Being vetted (1–7 days)",
  INFO_REQUIRED: "More information needed", APPROVED: "Approved", REJECTED: "Not approved", REVOKED: "Removed by SeloNaChipa",
};

export const NON_REFUNDABLE_NOTE = "The fee pays for vetting and is non-refundable, including if your application isn't approved.";

/* ------------------------------------------------- conversion: verified vs not (measured, never promised) */

export interface ConvRow { verified: boolean; byAgent: boolean; views: number; taps: number; carts: number; enquiries: number; orders: number }
export interface ConvGroup { listings: number; views: number; taps: number; carts: number; enquiries: number; orders: number;
  tapRate: number; cartRate: number; enquiryRate: number; orderRate: number }
const ratio = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 10_000) / 10_000 : 0);

export function convGroup(rows: ConvRow[]): ConvGroup {
  const t = rows.reduce((s, r) => ({ views: s.views + r.views, taps: s.taps + r.taps, carts: s.carts + r.carts, enquiries: s.enquiries + r.enquiries,
    orders: s.orders + r.orders }), { views: 0, taps: 0, carts: 0, enquiries: 0, orders: 0 });
  return { listings: rows.length, ...t, tapRate: ratio(t.taps, t.views), cartRate: ratio(t.carts, t.views), enquiryRate: ratio(t.enquiries, t.views),
    orderRate: ratio(t.orders, t.views) };
}

/** Rates are per view. `lift` is verified ÷ unverified order rate (null until both groups have views and orders). */
export function conversionReport(rows: ConvRow[]) {
  const verified = convGroup(rows.filter((r) => r.verified)), unverified = convGroup(rows.filter((r) => !r.verified));
  const lift = (a: number, b: number) => (a > 0 && b > 0 ? Math.round((a / b) * 100) / 100 : null);
  return {
    verified, unverified,
    agentVerified: convGroup(rows.filter((r) => r.byAgent && r.verified)), agentUnverified: convGroup(rows.filter((r) => r.byAgent && !r.verified)),
    lift: { tap: lift(verified.tapRate, unverified.tapRate), cart: lift(verified.cartRate, unverified.cartRate),
      enquiry: lift(verified.enquiryRate, unverified.enquiryRate), order: lift(verified.orderRate, unverified.orderRate) },
  };
}
