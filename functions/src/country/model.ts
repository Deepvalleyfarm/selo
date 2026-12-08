/**
 * Franchise Phase 8 — multi-country configuration: the pure rules (no Firestore).
 *
 * Each country has its own profile (currencies, timezone, language, settlement, delivery, compliance, terms), its own
 * SMS configuration and its own payment-gateway configuration. The two are separate (spec §11–12). Original transaction
 * amounts and currencies are never converted in place: consolidated reports convert copies with a recorded historical
 * rate (spec §10).
 */

export const OPERATING_STATUSES = ["planning", "pilot", "active", "suspended"] as const;
export type OperatingStatus = (typeof OPERATING_STATUSES)[number];

/** Message kinds routed per country (spec §11.1). Free text event types map onto these for reporting. */
export const SMS_PURPOSES = ["otp", "auth", "verification", "order", "restaurant", "dispatch", "delivery", "payment", "refund", "franchise", "support", "other"] as const;

/* ------------------------------------------------------------------ phone numbers → country */

export type CountryDial = { code: string; callingCode: string };
/** The country whose calling code prefixes this number (longest match wins). Digits only, international form. */
export function countryForMsisdn(raw: string, countries: CountryDial[]): { code: string; national: string } | null {
  const d = String(raw ?? "").replace(/\D/g, "");
  const hit = countries.filter((c) => c.callingCode && d.startsWith(c.callingCode.replace(/\D/g, ""))).sort((a, b) => b.callingCode.length - a.callingCode.length)[0];
  return hit ? { code: hit.code, national: d.slice(hit.callingCode.replace(/\D/g, "").length) } : null;
}

/** The national number starts with one of the allowed network prefixes and has an allowed length. */
export function destinationAllowed(national: string, prefixes: string[], lengths: number[]): boolean {
  if (!prefixes.length || !lengths.length) return false;
  return lengths.includes(national.length) && prefixes.some((p) => national.startsWith(p));
}

/* ------------------------------------------------------------------ SMS configuration */

export type SmsCountryConfig = {
  enabled: boolean;
  primary: string | null; backup: string | null; autoFailover: boolean;
  senderId: string; destinations: { prefixes: string[]; lengths: number[] };
  pricing: { perSegmentMinor: number; currency: string };
  retry: { maxAttempts: number };
  limits: { dailyMessages: number; monthlySpendCapMinor: number };
  templateOverrides: Record<string, string>;
  deliveryReports: boolean;
};

export function smsConfigProblems(c: SmsCountryConfig): string[] {
  const p: string[] = [];
  if (!c.primary) p.push("Choose the primary SMS provider.");
  if (c.backup && c.backup === c.primary) p.push("The backup must be a different provider.");
  if (!/^[A-Za-z0-9 ]{3,11}$/.test(c.senderId)) p.push("Sender ID must be 3–11 letters or digits.");
  if (!c.destinations.prefixes.length || c.destinations.prefixes.some((x) => !/^\d{1,4}$/.test(x))) p.push("List the mobile network prefixes (digits).");
  if (!c.destinations.lengths.length || c.destinations.lengths.some((x) => !(x >= 6 && x <= 12))) p.push("List the national number lengths (6–12).");
  if (!(c.pricing.perSegmentMinor >= 0) || !/^[A-Z]{3}$/.test(c.pricing.currency)) p.push("Set the price per SMS and its currency.");
  if (!(c.retry.maxAttempts >= 1 && c.retry.maxAttempts <= 3)) p.push("Attempts per provider must be 1–3.");
  if (!(c.limits.dailyMessages >= 0) || !(c.limits.monthlySpendCapMinor >= 0)) p.push("Limits can't be negative.");
  for (const [k, t] of Object.entries(c.templateOverrides)) if (!t.trim() || t.length > 459) p.push(`Template ${k} must be 1–459 characters.`);
  return p;
}

/** GSM-7 segments: one SMS up to 160 characters, then 153 per segment. Unicode (non-GSM) text: 70, then 67. */
export function segments(text: string): number {
  const unicode = /[^\x20-\x7E\n\r£¥èéùìòÇØøÅåÄÖÑÜ§¿äöñüà]/.test(text);
  const [one, many] = unicode ? [70, 67] : [160, 153];
  return text.length <= one ? 1 : Math.ceil(text.length / many);
}

/** Would sending these segments break the country's limits? usage = this day's count and this month's spend. */
export function limitProblem(usage: { dayMessages: number; monthSpendMinor: number }, c: SmsCountryConfig, segs: number): "daily_limit" | "monthly_cap" | null {
  if (c.limits.dailyMessages > 0 && usage.dayMessages + 1 > c.limits.dailyMessages) return "daily_limit";
  if (c.limits.monthlySpendCapMinor > 0 && usage.monthSpendMinor + segs * c.pricing.perSegmentMinor > c.limits.monthlySpendCapMinor) return "monthly_cap";
  return null;
}

/** A country's wording for a template: {1}, {2}… are the template's arguments in order. Missing arguments → null (use the default text). */
export function renderOverride(tpl: string | undefined, args: unknown[]): string | null {
  if (!tpl) return null;
  const used = [...tpl.matchAll(/\{(\d+)\}/g)].map((m) => Number(m[1]));
  if (used.some((n) => n < 1 || n > args.length)) return null;
  return tpl.replace(/\{(\d+)\}/g, (_, n) => String(args[Number(n) - 1] ?? ""));
}

/* ------------------------------------------------------------------ payment gateway configuration */

export type Gateway = {
  providerId: string; priority: number; mode: "test" | "production"; enabled: boolean;
  currencies: string[]; minMinor: number; maxMinor: number; feePct: number; feeFixedMinor: number; settlementAccountHint: string;
};
export type PaymentCountryConfig = { routingEnabled: boolean; autoFailover: boolean; gateways: Gateway[] };

export function paymentConfigProblems(c: PaymentCountryConfig, currency: string): string[] {
  const p: string[] = [];
  const live = c.gateways.filter((g) => g.enabled);
  if (!live.length) p.push("Add at least one enabled payment gateway.");
  if (new Set(c.gateways.map((g) => g.providerId)).size !== c.gateways.length) p.push("Each gateway can be listed once.");
  for (const g of c.gateways) {
    if (!g.currencies.includes(currency)) p.push(`${g.providerId} must support ${currency}.`);
    if (!(g.minMinor >= 0) || !(g.maxMinor > g.minMinor)) p.push(`${g.providerId}: the maximum must be above the minimum.`);
    if (!(g.feePct >= 0 && g.feePct <= 20) || !(g.feeFixedMinor >= 0)) p.push(`${g.providerId}: fees out of range.`);
  }
  if (c.routingEnabled && !live.some((g) => g.mode === "production")) p.push("Live routing needs a gateway in production mode.");
  return p;
}

/** Enabled gateways in priority order: the first is active, the second the backup. */
export const gatewayOrder = (c: PaymentCountryConfig) => c.gateways.filter((g) => g.enabled).sort((a, b) => a.priority - b.priority);

/** Is this amount inside the gateway's limits? */
export const withinLimits = (g: Gateway, amountMinor: number) => amountMinor >= g.minMinor && amountMinor <= g.maxMinor;

/* ------------------------------------------------------------------ activation checklist */

export type ChecklistItem = { key: string; label: string; ok: boolean; requiredFor: "pilot" | "active" };
export function activationChecklist(country: Record<string, any>, sms: SmsCountryConfig | null, pay: PaymentCountryConfig | null, opts: { smsFallsBackToDeployment: boolean; paymentsFallBackToDeployment: boolean; commerceOk?: boolean }): ChecklistItem[] {
  const tax = country.tax?.mode && country.tax.mode !== "not_configured";
  const smsOk = (sms?.enabled && smsConfigProblems(sms).length === 0) || opts.smsFallsBackToDeployment;
  const payOk = (pay && paymentConfigProblems(pay, country.currency).length === 0 && pay.routingEnabled) || opts.paymentsFallBackToDeployment;
  const legal = country.compliance?.legalReview?.status === "approved";
  return [
    { key: "profile", label: "Currency, calling code, timezone and language set", ok: !!(country.currency && country.callingCode && country.timezone && country.language), requiredFor: "pilot" },
    { key: "tax", label: "Tax configured (or confirmed as none)", ok: !!tax, requiredFor: "pilot" },
    { key: "sms", label: "SMS provider configured for this country", ok: !!smsOk, requiredFor: "pilot" },
    { key: "payments", label: "Payment gateway configured and routing on", ok: !!payOk, requiredFor: "pilot" },
    { key: "kyc", label: "KYC documents required in this country listed", ok: (country.compliance?.kycDocuments ?? []).length > 0, requiredFor: "active" },
    { key: "legal", label: "Local legal and regulatory review recorded as approved", ok: legal, requiredFor: "active" },
    { key: "terms", label: "Country terms, privacy and refund policies linked", ok: !!(country.policies?.termsUrl && country.policies?.privacyUrl && country.policies?.refundPolicyUrl), requiredFor: "active" },
    { key: "settlement", label: "Settlement currency and payout timing set", ok: !!country.settlement?.currency, requiredFor: "active" },
    { key: "commerce", label: "Local prices set: delivery and platform fees in the country's currency", ok: !!(opts.commerceOk), requiredFor: "active" },
  ];
}
export const missingFor = (items: ChecklistItem[], target: OperatingStatus) =>
  items.filter((i) => !i.ok && (target === "active" ? true : target === "pilot" ? i.requiredFor === "pilot" : false));

/* ------------------------------------------------------------------ currencies and FX (consolidated reporting) */

export type FxRate = { id: string; base: string; quote: string; rate: number; source: string; asOfMs: number };
/** The latest recorded rate base→quote on or before the moment (historical rate). Same currency → 1. */
export function rateAt(rates: FxRate[], base: string, quote: string, atMs: number): FxRate | { id: "identity"; rate: 1; source: "same currency"; asOfMs: number } | null {
  if (base === quote) return { id: "identity", rate: 1, source: "same currency", asOfMs: atMs };
  return rates.filter((r) => r.base === base && r.quote === quote && r.asOfMs <= atMs).sort((a, b) => b.asOfMs - a.asOfMs)[0] ?? null;
}
/** Convert minor units between currencies with their own precision. Rounds half away from zero, once, at the end. */
export function convertMinor(amountMinor: number, fromPrecision: number, toPrecision: number, rate: number): number {
  const major = amountMinor / 10 ** fromPrecision;
  const v = major * rate * 10 ** toPrecision;
  return Math.sign(v) * Math.round(Math.abs(v));
}

export type ReportEvent = { id: string; countryCode: string; currency: string; amountMinor: number; atMs: number };
export type CountryMoney = { code: string; currency: string; precision: number };
/**
 * Consolidate per-country amounts into a reporting currency. Originals are kept per country in their own currency; each
 * event is converted with the rate in force at its time. Events without a rate are reported as unconverted, never guessed.
 */
export function consolidate(events: ReportEvent[], rates: FxRate[], reporting: { currency: string; precision: number }, countries: CountryMoney[]) {
  const byCountry = new Map<string, { code: string; currency: string; originalMinor: number; convertedMinor: number; events: number; unconverted: number; unconvertedMinor: number; ratesUsed: Set<string> }>();
  const prec = new Map(countries.map((c) => [c.code, c.precision]));
  let total = 0, missing = 0;
  for (const e of events) {
    const k = `${e.countryCode}:${e.currency}`;
    const row = byCountry.get(k) ?? { code: e.countryCode, currency: e.currency, originalMinor: 0, convertedMinor: 0, events: 0, unconverted: 0, unconvertedMinor: 0, ratesUsed: new Set<string>() };
    row.originalMinor += e.amountMinor; row.events++;
    const r = rateAt(rates, e.currency, reporting.currency, e.atMs);
    if (!r) { row.unconverted++; row.unconvertedMinor += e.amountMinor; missing++; }
    else { const v = convertMinor(e.amountMinor, prec.get(e.countryCode) ?? 2, reporting.precision, r.rate); row.convertedMinor += v; total += v; row.ratesUsed.add(r.id); }
    byCountry.set(k, row);
  }
  return { reportingCurrency: reporting.currency, totalConvertedMinor: total, eventsWithoutRate: missing,
    countries: [...byCountry.values()].map((r) => ({ ...r, ratesUsed: [...r.ratesUsed] })).sort((a, b) => a.code.localeCompare(b.code)) };
}
