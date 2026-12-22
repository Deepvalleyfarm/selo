/**
 * Franchise Phase 8 — Country configuration in the Global Franchise Control Centre (spec §10–12).
 *
 *   countries/{cc}            profile (Phase 4 fields + supported currencies, settlement, delivery, compliance, policies, operating status)
 *   countrySms/{cc}           SMS and communications setup — separate from payments
 *   countryPayments/{cc}      payment gateways — separate from SMS; uses the existing payment providers (no second payment system)
 *   fxRates/{id}              append-only exchange rates with source and time
 *   consolidatedReports/{id}  saved multi-currency reports: originals per country + converted copies + the rates used
 *
 * Credentials are never stored here: gateways and SMS providers point at the providers saved under Payment & SMS providers,
 * whose secrets are encrypted and write-only. Only a Super Admin changes configuration; every change is audited.
 */
import { FieldValue } from "firebase-admin/firestore";
import { HttpsError, type CallableRequest } from "firebase-functions/v2/https";
import { onCall } from "../activity";
import { db } from "../config";
import { audit } from "../util";
import { requireScopedAdmin } from "../franchise/scope";
import {
  activationChecklist, consolidate, missingFor, OPERATING_STATUSES, paymentConfigProblems, smsConfigProblems,
  type FxRate, type Gateway, type OperatingStatus, type PaymentCountryConfig, type SmsCountryConfig,
} from "./model";
import { clearCountryCache, HOME_COUNTRY } from "./routing";
import { LAUNCH_COUNTRIES } from "../phone";
import { referenceProfile, STANDARD_POLICIES, suggestedKyc } from "./reference";

const ip = (r: CallableRequest) => r.rawRequest?.ip;
const str = (v: unknown, max = 200) => String(v ?? "").trim().slice(0, max);
const num = (v: unknown, dflt = 0) => { const n = Number(v); return Number.isFinite(n) ? n : dflt; };
const int = (v: unknown, dflt = 0) => Math.round(num(v, dflt));
const ccOf = (v: unknown) => { const c = str(v, 2).toUpperCase(); if (!/^[A-Z]{2}$/.test(c)) throw new HttpsError("invalid-argument", "Use the 2-letter country code."); return c; };
const superOnly = (req: CallableRequest) => requireScopedAdmin(req, "super_admin" as any);
const READ = ["operations", "finance", "analyst", "compliance"] as any[];
const httpsUrl = (v: unknown, what: string) => { const u = str(v, 300); if (u && !/^https:\/\/[^\s]+$/.test(u)) throw new HttpsError("invalid-argument", `${what} must be an https:// link.`); return u; };
const reasonOf = (v: unknown) => { const r = str(v, 500); if (r.length < 5) throw new HttpsError("invalid-argument", "Give a reason (kept in the audit log)."); return r; };

async function countryDoc(cc: string) {
  const c = (await db.doc(`countries/${cc}`).get()).data();
  if (!c) throw new HttpsError("not-found", `Country ${cc} isn't set up. Add it under Countries & tax first.`);
  return c;
}
// Zambia predates operating statuses (it is live); any other country without one is still being planned.
const operatingStatusOf = (c: Record<string, any>, cc?: string) => (c.operatingStatus ?? (c.status === "inactive" ? "suspended" : (cc ?? c.code) === HOME_COUNTRY ? "active" : "planning")) as OperatingStatus;

async function providersByKind(kind: "sms" | "payments") {
  const s = await db.collection("railProviders").where("kind", "==", kind).get();
  return s.docs.map((d) => ({ id: d.id, name: d.get("name"), type: d.get("type"), status: d.get("status") ?? "enabled" }));
}

async function checklistFor(cc: string, c: Record<string, any>) {
  const [sms, pay, com] = await Promise.all([db.doc(`countrySms/${cc}`).get(), db.doc(`countryPayments/${cc}`).get(), db.doc(`countryCommerce/${cc}`).get()]);
  // Zambia keeps its existing deployment providers (Beem, Lipila) until its own setup is saved.
  const home = cc === HOME_COUNTRY;
  return activationChecklist(c, (sms.data() ?? null) as SmsCountryConfig | null, (pay.data() ?? null) as PaymentCountryConfig | null,
    { smsFallsBackToDeployment: home && !sms.get("enabled"), paymentsFallBackToDeployment: home && !pay.get("routingEnabled"),
      // Zambia's prices are the platform config and vehicle tariffs; elsewhere the country's own commerce settings.
      commerceOk: home || (com.exists && com.get("currency") === c.currency && (com.get("deliveryBaseMinor") ?? 0) + (com.get("deliveryMinMinor") ?? 0) > 0) });
}

/* ------------------------------------------------------------------ read */

export const admin_countryConfig = onCall(async (req) => {
  await requireScopedAdmin(req, ...READ);
  const cc = ccOf(req.data?.code);
  const c = await countryDoc(cc);
  const month = new Date().toISOString().slice(0, 7);
  const [sms, pay, usage, smsProviders, payProviders, health, attempts, commerce] = await Promise.all([
    db.doc(`countrySms/${cc}`).get(), db.doc(`countryPayments/${cc}`).get(), db.doc(`smsUsage/${cc}_${month}`).get(),
    providersByKind("sms"), providersByKind("payments"), db.collection("railHealth").get(),
    db.collection("smsAttempts").where("country", "==", cc).orderBy("atMs", "desc").limit(50).get().catch(() => null),
    db.doc(`countryCommerce/${cc}`).get(),
  ]);
  const h = Object.fromEntries(health.docs.map((d) => [d.id, { ok: d.get("ok") ?? 0, fail: d.get("fail") ?? 0, lastError: d.get("lastError") ?? null }]));
  return {
    country: { ...c, code: cc, operatingStatus: operatingStatusOf(c, cc), updatedAt: null, registrationFeeMinor: c.registrationFeeMinor ?? null, signupOpen: c.signupOpen !== false },
    sms: sms.data() ?? null, payments: pay.data() ?? null, commerce: commerce.data() ?? null, checklist: await checklistFor(cc, c),
    smsUsage: usage.data() ?? null, recentSmsErrors: (attempts?.docs ?? []).map((d) => d.data()).filter((x) => !x.ok).slice(0, 20),
    providers: { sms: [{ id: "env", name: "Beem (deployment settings)", type: "beem", status: "enabled" }, ...smsProviders],
      payments: [...(cc === HOME_COUNTRY ? [{ id: "env", name: "Lipila (deployment settings)", type: "lipila", status: "enabled" }] : []), ...payProviders] },
    health: { sms: h.env_sms ?? null, payments: h.env_payments ?? null, byProvider: h },
    reference: { profile: referenceProfile(cc), kyc: suggestedKyc(cc), policies: STANDARD_POLICIES },
  };
});

/* ------------------------------------------------------------------ profile (spec §10) */

export const admin_countryProfile_save = onCall(async (req) => {
  const a = await superOnly(req);
  const cc = ccOf(req.data?.code);
  const before = await countryDoc(cc);
  const d = req.data ?? {};
  // Currency, calling code, timezone and language: what the admin typed, else what's saved, else the reference data.
  const ref = referenceProfile(cc);
  const currency = (str(d.currency, 3).toUpperCase() || before.currency || ref?.currency || "").toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new HttpsError("invalid-argument", "Use the 3-letter currency code (e.g. ZMW).");
  const callingCode = (() => { const t = str(d.callingCode, 6) || before.callingCode || ref?.callingCode || ""; const digits = t.replace(/\D/g, "");
    if (!/^\d{1,4}$/.test(digits)) throw new HttpsError("invalid-argument", "Enter the calling code, e.g. +260."); return `+${digits}`; })();
  const timezone = str(d.timezone, 60) || before.timezone || ref?.timezone || "";
  if (!/^[A-Za-z]+\/[A-Za-z_\-\/]+$/.test(timezone)) throw new HttpsError("invalid-argument", "Enter the timezone, e.g. Africa/Lusaka.");
  const language = (str(d.language, 10) || before.language || ref?.language || "").toLowerCase();
  if (!/^[a-z]{2}(-[a-z]{2})?$/.test(language)) throw new HttpsError("invalid-argument", "Enter the language code, e.g. en.");
  if (before.currency && currency !== before.currency) throw new HttpsError("failed-precondition", `The currency is ${before.currency}. Change it under Countries & tax, where its effect on prices is checked.`);
  const supported = [...new Set([currency, ...((Array.isArray(d.supportedCurrencies) ? d.supportedCurrencies : []) as unknown[]).map((x) => str(x, 3).toUpperCase())])].filter((x) => /^[A-Z]{3}$/.test(x)).slice(0, 8);
  const settleCur = str(d.settlement?.currency, 3).toUpperCase() || currency;
  if (!supported.includes(settleCur)) throw new HttpsError("invalid-argument", "The settlement currency must be one of the supported currencies.");
  const review = d.compliance?.legalReview ?? {};
  const reviewStatus = ["not_started", "in_progress", "approved", "rejected"].includes(review.status) ? review.status : "not_started";
  if (reviewStatus === "approved" && (str(review.reviewer).length < 3 || !num(review.dateMs))) throw new HttpsError("invalid-argument", "Record who approved the legal review and when.");
  const patch = {
    currency, callingCode, timezone, language,
    supportedCurrencies: supported,
    settlement: { currency: settleCur, payoutDelayDays: Math.max(0, Math.min(30, int(d.settlement?.payoutDelayDays, 0))), notes: str(d.settlement?.notes, 500) },
    delivery: { enabled: d.delivery?.enabled !== false, distanceUnit: d.delivery?.distanceUnit === "mi" ? "mi" : "km", notes: str(d.delivery?.notes, 500) },
    compliance: { kycDocuments: ((Array.isArray(d.compliance?.kycDocuments) ? d.compliance.kycDocuments : []) as unknown[]).map((x) => str(x, 80)).filter(Boolean).slice(0, 12),
      dataProtection: str(d.compliance?.dataProtection, 1000), regulatorNotes: str(d.compliance?.regulatorNotes, 2000),
      legalReview: { status: reviewStatus, reviewer: str(review.reviewer, 120), firm: str(review.firm, 120), dateMs: num(review.dateMs) || null, note: str(review.note, 1000) } },
    // Sign-up in this country (only while it's in pilot or active). Seller/agent fee in the country's minor units; null = not open to them yet.
    signupOpen: d.signupOpen !== false,
    registrationFeeMinor: d.registrationFeeMinor === null || d.registrationFeeMinor === "" || d.registrationFeeMinor === undefined ? null : Math.max(0, int(d.registrationFeeMinor)),
    policies: { termsUrl: httpsUrl(d.policies?.termsUrl, "Terms"), privacyUrl: httpsUrl(d.policies?.privacyUrl, "Privacy policy"), refundPolicyUrl: httpsUrl(d.policies?.refundPolicyUrl, "Refund policy") },
    profileUpdatedBy: a.email, profileUpdatedAt: FieldValue.serverTimestamp(),
  };
  await db.doc(`countries/${cc}`).set(patch, { merge: true });
  clearCountryCache();
  await audit(a, "country.profile_save", `countries/${cc}`, { currency: before.currency ?? null, callingCode: before.callingCode ?? null, timezone: before.timezone ?? null, language: before.language ?? null, supportedCurrencies: before.supportedCurrencies ?? null, settlement: before.settlement ?? null, compliance: before.compliance ?? null,
    policies: before.policies ?? null, signupOpen: before.signupOpen ?? null, registrationFeeMinor: before.registrationFeeMinor ?? null }, { ...patch, profileUpdatedAt: null }, ip(req));
  return { ok: true };
});

/** planning → pilot → active (or suspended). Pilot and active are refused until the checklist for that level passes. */
export const admin_country_setOperatingStatus = onCall(async (req) => {
  const a = await superOnly(req);
  const cc = ccOf(req.data?.code);
  const c = await countryDoc(cc);
  const to = req.data?.status as OperatingStatus;
  if (!OPERATING_STATUSES.includes(to)) throw new HttpsError("invalid-argument", "Choose planning, pilot, active or suspended.");
  const reason = reasonOf(req.data?.reason);
  const missing = missingFor(await checklistFor(cc, c), to);
  if (missing.length) throw new HttpsError("failed-precondition", `Not ready for ${to}: ${missing.map((m) => m.label).join("; ")}.`);
  const from = operatingStatusOf(c, cc);
  await db.doc(`countries/${cc}`).set({ operatingStatus: to, operatingStatusHistory: FieldValue.arrayUnion({ from, to, by: a.email, atMs: Date.now(), reason }) }, { merge: true });
  clearCountryCache();
  await audit(a, "country.operating_status", `countries/${cc}`, { operatingStatus: from }, { operatingStatus: to, reason }, ip(req));
  return { ok: true };
});

/* ------------------------------------------------------------------ SMS (spec §11) */

export const admin_countrySms_save = onCall(async (req) => {
  const a = await superOnly(req);
  const cc = ccOf(req.data?.code);
  const c = await countryDoc(cc);
  const d = req.data ?? {};
  const list = (v: unknown, re: RegExp) => [...new Set(((Array.isArray(v) ? v : String(v ?? "").split(/[,\s]+/)) as unknown[]).map((x) => str(x, 6)).filter((x) => re.test(x)))];
  const overrides: Record<string, string> = {};
  for (const [k, v] of Object.entries((d.templateOverrides ?? {}) as Record<string, unknown>)) if (/^[A-Z0-9_]{2,60}$/.test(k) && str(v, 500)) overrides[k] = str(v, 500);
  const cfg: SmsCountryConfig = {
    enabled: d.enabled === true, primary: str(d.primary, 80) || null, backup: str(d.backup, 80) || null, autoFailover: d.autoFailover !== false,
    senderId: str(d.senderId, 11), destinations: { prefixes: list(d.destinations?.prefixes, /^\d{1,4}$/), lengths: list(d.destinations?.lengths, /^\d{1,2}$/).map(Number) },
    pricing: { perSegmentMinor: Math.max(0, int(d.pricing?.perSegmentMinor)), currency: str(d.pricing?.currency, 3).toUpperCase() || c.currency },
    retry: { maxAttempts: Math.max(1, Math.min(3, int(d.retry?.maxAttempts, 1))) },
    limits: { dailyMessages: Math.max(0, int(d.limits?.dailyMessages)), monthlySpendCapMinor: Math.max(0, int(d.limits?.monthlySpendCapMinor)) },
    templateOverrides: overrides, deliveryReports: d.deliveryReports !== false,
  };
  const problems = smsConfigProblems(cfg);
  const known = new Set(["env", ...(await providersByKind("sms")).filter((p) => p.status !== "disabled").map((p) => p.id)]);
  for (const p of [cfg.primary, cfg.backup]) if (p && !known.has(p)) problems.push(`SMS provider ${p} isn't an enabled SMS provider.`);
  if (cfg.enabled && problems.length) throw new HttpsError("failed-precondition", problems.join(" "));
  const reason = reasonOf(d.reason);
  const ref = db.doc(`countrySms/${cc}`), before = (await ref.get()).data() ?? null;
  await ref.set({ ...cfg, country: cc, updatedBy: a.email, updatedAtMs: Date.now() });
  clearCountryCache();
  await audit(a, "country.sms_save", ref.path, before, { ...cfg, reason }, ip(req));
  return { ok: true, problems };
});

/** Send a test SMS through the country's setup (works before the country operates; not counted against limits). */
export const admin_countrySms_test = onCall(async (req) => {
  const a = await requireScopedAdmin(req, "operations" as any);
  if (a.scope !== null) throw new HttpsError("permission-denied", "Area-limited admins can't send test messages.");
  const cc = ccOf(req.data?.code);
  const to = "+" + str(req.data?.msisdn, 20).replace(/\D/g, "");
  const { countryOf, countrySendSms } = await import("./routing");
  const hit = await countryOf(to);
  if (hit?.code !== cc) throw new HttpsError("invalid-argument", `That number isn't a ${cc} number (check the calling code).`);
  const r = await countrySendSms(to, `SeloNaChipa test message for ${cc}.`, { eventType: "TEST", referenceId: `test-${Date.now()}` });
  await audit(a, "country.sms_test", `countrySms/${cc}`, null, { ok: r?.ok ?? false, provider: r?.provider ?? null, error: r?.error ?? null }, ip(req));
  return r ?? { ok: false, provider: "none", error: "country_not_configured" };
});

/* ------------------------------------------------------------------ payment gateways (spec §12) */

export const admin_countryPayments_save = onCall(async (req) => {
  const a = await superOnly(req);
  const cc = ccOf(req.data?.code);
  const c = await countryDoc(cc);
  const d = req.data ?? {};
  const gateways: Gateway[] = ((Array.isArray(d.gateways) ? d.gateways : []) as any[]).slice(0, 6).map((g, i) => ({
    providerId: str(g.providerId, 80), priority: int(g.priority, i + 1), mode: g.mode === "production" ? "production" : "test", enabled: g.enabled !== false,
    currencies: [...new Set(((Array.isArray(g.currencies) ? g.currencies : [c.currency]) as unknown[]).map((x) => str(x, 3).toUpperCase()).filter((x) => /^[A-Z]{3}$/.test(x)))],
    minMinor: Math.max(0, int(g.minMinor)), maxMinor: Math.max(0, int(g.maxMinor)), feePct: num(g.feePct), feeFixedMinor: Math.max(0, int(g.feeFixedMinor)),
    settlementAccountHint: str(g.settlementAccountHint, 40).replace(/\d(?=\d{4})/g, "•"),
  }));
  const cfg: PaymentCountryConfig = { routingEnabled: d.routingEnabled === true, autoFailover: d.autoFailover !== false, gateways };
  const problems = paymentConfigProblems(cfg, c.currency);
  const known = new Set([...(cc === HOME_COUNTRY ? ["env"] : []), ...(await providersByKind("payments")).filter((p) => p.status !== "disabled").map((p) => p.id)]);
  for (const g of gateways) if (!known.has(g.providerId)) problems.push(g.providerId === "env" ? "Deployment Lipila serves Zambia only." : `Payment provider ${g.providerId} isn't an enabled payment provider.`);
  if ((cfg.routingEnabled || gateways.length) && problems.length) throw new HttpsError("failed-precondition", problems.join(" "));
  const reason = reasonOf(d.reason);
  // Switching live payment routing on or off is a production payment change: it needs an explicit confirmation.
  const ref = db.doc(`countryPayments/${cc}`), before = (await ref.get()).data() ?? null;
  if (!!before?.routingEnabled !== cfg.routingEnabled && d.confirmProductionChange !== true) throw new HttpsError("failed-precondition", "Turning live payment routing on or off changes where real payments go. Confirm the production change to continue.");
  await ref.set({ ...cfg, country: cc, updatedBy: a.email, updatedAtMs: Date.now() });
  clearCountryCache();
  const { clearRailsCache } = await import("../rails/store");
  clearRailsCache();
  await audit(a, "country.payments_save", ref.path, before, { ...cfg, reason }, ip(req));
  return { ok: true };
});

/* ------------------------------------------------------------------ FX and consolidated reporting (spec §10) */

export const admin_fxRate_add = onCall(async (req) => {
  const a = await requireScopedAdmin(req, "finance" as any);
  if (a.scope !== null) throw new HttpsError("permission-denied", "Area-limited admins can't record exchange rates.");
  const d = req.data ?? {};
  const base = str(d.base, 3).toUpperCase(), quote = str(d.quote, 3).toUpperCase(), rate = num(d.rate), source = str(d.source, 120), asOfMs = int(d.asOfMs, Date.now());
  if (!/^[A-Z]{3}$/.test(base) || !/^[A-Z]{3}$/.test(quote) || base === quote) throw new HttpsError("invalid-argument", "Choose two different 3-letter currencies.");
  if (!(rate > 0 && rate < 1e7)) throw new HttpsError("invalid-argument", "Enter a positive rate (1 base = rate quote).");
  if (source.length < 3) throw new HttpsError("invalid-argument", "Name the rate's source (for example, Bank of Zambia mid-rate).");
  if (asOfMs > Date.now() + 60_000) throw new HttpsError("invalid-argument", "A rate can't be dated in the future.");
  const ref = await db.collection("fxRates").add({ base, quote, rate, source, asOfMs, enteredBy: a.email, createdAtMs: Date.now() });
  await audit(a, "country.fx_rate_add", ref.path, null, { base, quote, rate, source, asOfMs }, ip(req));
  return { ok: true, id: ref.id };
});

export const admin_fxRates = onCall(async (req) => {
  await requireScopedAdmin(req, ...READ);
  const s = await db.collection("fxRates").orderBy("asOfMs", "desc").limit(200).get();
  return { rates: s.docs.map((d) => ({ id: d.id, ...d.data() })) };
});

/**
 * Consolidated report: territory-stamped platform revenue per country in its own currency, plus a converted copy in the
 * reporting currency using the rate in force at each transaction. Saved with the rates used. Source records untouched.
 */
export const admin_consolidatedReport = onCall(async (req) => {
  const a = await requireScopedAdmin(req, "finance", "analyst");
  if (a.scope !== null) throw new HttpsError("permission-denied", "Consolidated reports are for global finance and analysts.");
  const fromMs = int(req.data?.fromMs), toMs = int(req.data?.toMs);
  if (!(fromMs > 0 && toMs > fromMs && toMs - fromMs <= 400 * 86_400_000)) throw new HttpsError("invalid-argument", "Choose a period of up to 400 days.");
  const reportingCurrency = str(req.data?.reportingCurrency, 3).toUpperCase() || "ZMW";
  const [ev, rates, countries] = await Promise.all([
    db.collection("franchiseRevenueEvents").where("atMs", ">=", fromMs).where("atMs", "<", toMs).limit(20_000).get(),
    db.collection("fxRates").get(), db.collection("countries").get(),
  ]);
  const cs = countries.docs.map((d) => ({ code: d.id, currency: String(d.get("currency") ?? "ZMW"), precision: Number(d.get("precision") ?? 2) }));
  const cur = new Map(cs.map((c) => [c.code, c]));
  const reportingPrecision = cs.find((c) => c.currency === reportingCurrency)?.precision ?? 2;
  const events = ev.docs.map((d) => ({ id: d.id, countryCode: String(d.get("countryCode") ?? HOME_COUNTRY), currency: cur.get(String(d.get("countryCode") ?? HOME_COUNTRY))?.currency ?? "ZMW",
    amountMinor: Number(d.get("amountNgwee") ?? 0), atMs: Number(d.get("atMs")) }));
  const out = consolidate(events, rates.docs.map((d) => ({ id: d.id, ...d.data() }) as FxRate), { currency: reportingCurrency, precision: reportingPrecision }, cs);
  const ref = await db.collection("consolidatedReports").add({ fromMs, toMs, ...out, truncated: ev.size >= 20_000, generatedBy: a.email, generatedAtMs: Date.now(),
    note: "Original amounts stay in each country's currency. Converted values use the recorded rate in force at each transaction." });
  await audit(a, "country.consolidated_report", ref.path, null, { fromMs, toMs, reportingCurrency }, ip(req));
  return { id: ref.id, ...out, truncated: ev.size >= 20_000 };
});

/* ------------------------------------------------------------------ launch countries */

/**
 * Adds the launch countries that aren't set up yet, with reference data only (name, currency, precision, calling code,
 * timezone, language), in planning: no sign-up, SMS or payments until each is configured and moved to pilot.
 * Tax is left "not configured" and nothing existing is changed.
 */
export const admin_country_seedLaunchSet = onCall(async (req) => {
  const a = await superOnly(req);
  const created: string[] = [], skipped: string[] = [];
  for (const lc of LAUNCH_COUNTRIES) {
    const ref = db.doc(`countries/${lc.code}`);
    const made = await db.runTransaction(async (tx) => {
      if ((await tx.get(ref)).exists) return false;
      tx.create(ref, { code: lc.code, name: lc.name, currency: lc.currency, precision: lc.precision, callingCode: lc.callingCode, timezone: lc.timezone, language: lc.language,
        supportedCurrencies: lc.supportedCurrencies ?? [lc.currency], tax: { mode: "not_configured", ratePct: 0, label: "" }, status: "active", operatingStatus: "planning",
        operatingStatusHistory: [{ from: null, to: "planning", by: a.email, atMs: Date.now(), reason: "Launch country added" }],
        signupOpen: true, registrationFeeMinor: null, createdBy: a.email, createdAt: FieldValue.serverTimestamp(),
        note: "Reference data only. Confirm currency, tax, SMS and payment providers before pilot." });
      return true;
    });
    (made ? created : skipped).push(lc.code);
  }
  clearCountryCache();
  await audit(a, "country.seed_launch_set", "countries", null, { created, skipped }, ip(req));
  return { ok: true, created, skipped };
});
