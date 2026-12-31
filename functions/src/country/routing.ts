/**
 * Franchise Phase 8 — per-country SMS and payment routing, used by sms.ts and rails/payments.ts.
 *
 *   countrySms/{cc}       the country's SMS setup (providers, sender ID, destinations, price, retries, limits, templates)
 *   countryPayments/{cc}  the country's payment gateways (priority, mode, currencies, limits, fees, settlement hint)
 *   smsUsage/{cc}_{YYYY-MM} and smsUsage/{cc}_{YYYY-MM-DD}   messages, segments, spend and failures per provider
 *   smsAttempts/{id}      one row per provider attempt (actual cost per provider and country, errors)
 *   smsIdem/{key}         duplicate guard for the same message to the same number within a minute
 *
 * Zambia keeps working exactly as before until a Super Admin saves an enabled Zambia SMS setup or turns on Zambia
 * payment routing: until then these functions return null and the existing (global) route is used.
 */
import { createHash } from "node:crypto";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { logger } from "firebase-functions/v2";
import { db } from "../config";
import { SENSITIVE_EVENTS } from "../beem/sms-templates";
import { countryForMsisdn, gatewayOrder, limitProblem, renderOverride, segments, withinLimits, type CountryDial, type PaymentCountryConfig, type SmsCountryConfig } from "./model";

export const HOME_COUNTRY = "ZM";
const TTL = 30_000;
const cache = new Map<string, { at: number; v: unknown }>();
async function cached<T>(k: string, load: () => Promise<T>): Promise<T> {
  const c = cache.get(k); if (c && Date.now() - c.at < TTL) return c.v as T;
  const v = await load(); cache.set(k, { at: Date.now(), v }); return v;
}
export const clearCountryCache = () => cache.clear();

export async function countryDials(): Promise<(CountryDial & { operatingStatus: string; currency: string; precision: number })[]> {
  return cached("dials", async () => (await db.collection("countries").get()).docs.map((d) => ({ code: d.id, callingCode: String(d.get("callingCode") ?? (d.id === HOME_COUNTRY ? "260" : "")),
    operatingStatus: String(d.get("operatingStatus") ?? (d.get("status") === "inactive" ? "suspended" : d.id === HOME_COUNTRY ? "active" : "planning")), currency: d.get("currency") ?? "ZMW", precision: d.get("precision") ?? 2 })));
}
export const smsConfig = (cc: string) => cached(`sms:${cc}`, async () => ((await db.doc(`countrySms/${cc}`).get()).data() ?? null) as SmsCountryConfig | null);
export const paymentConfig = (cc: string) => cached(`pay:${cc}`, async () => ((await db.doc(`countryPayments/${cc}`).get()).data() ?? null) as PaymentCountryConfig | null);

export async function countryOf(msisdn: string) {
  const all = await countryDials().catch(() => []);
  const hit = countryForMsisdn(msisdn, all.length ? all : [{ code: HOME_COUNTRY, callingCode: "260" }]);
  if (!hit) return null;
  return { ...hit, country: all.find((c) => c.code === hit.code) ?? null };
}

/* ------------------------------------------------------------------ SMS */

export interface CountrySmsResult { ok: boolean; provider: string; error?: string; requestId?: string; providerId?: string; country?: string; duplicate?: boolean; /** It may already have been sent (see rails/sms). */ unconfirmed?: boolean; messageRef?: string }
type Meta = { eventType?: string; referenceId?: string; sensitive?: boolean };
const month = (ms: number) => new Date(ms).toISOString().slice(0, 7), dayKey = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const transient = (e?: string) => !!e && (/network|timeout|abort/i.test(e) || /HTTP 503/.test(e) || /HTTP 429/.test(e));

/** A country's own wording for a template (null = the default text). */
export async function countryTemplateText(to: string, template: string, args: unknown[]): Promise<string | null> {
  const c = await countryOf(to).catch(() => null);
  if (!c) return null;
  const cfg = await smsConfig(c.code).catch(() => null);
  return cfg?.enabled ? renderOverride(cfg.templateOverrides?.[template], args) : null;
}

/**
 * Send through the recipient's country setup. null = no country setup applies (a Zambian number with no enabled Zambia
 * setup): the caller uses the existing route, unchanged.
 */
export async function countrySendSms(to: string, text: string, meta: Meta, nowMs = Date.now()): Promise<CountrySmsResult | null> {
  const c = await countryOf(to).catch(() => null);
  if (!c) return null;
  const cfg = await smsConfig(c.code).catch(() => null);
  if (!cfg?.enabled) return c.code === HOME_COUNTRY ? null : { ok: false, provider: "none", error: "country_not_configured", country: c.code };
  const test = meta.eventType === "TEST";
  if (!test && c.country && !["pilot", "active"].includes(c.country.operatingStatus)) return { ok: false, provider: "none", error: "country_not_operating", country: c.code };
  const { destinationAllowed } = await import("./model");
  if (!destinationAllowed(c.national, cfg.destinations.prefixes, cfg.destinations.lengths)) return { ok: false, provider: "none", error: "invalid_number", country: c.code };
  const segs = segments(text);
  // Duplicate guard: the same text to the same number for the same event within a minute is sent once (codes the user
  // asked to resend are exempt — they have their own cooldowns).
  if (meta.referenceId && !meta.sensitive && !SENSITIVE_EVENTS.has(meta.eventType ?? "")) {
    const key = createHash("sha256").update([c.code, to, meta.eventType ?? "", meta.referenceId, text].join("|")).digest("hex").slice(0, 40);
    const fresh = await db.runTransaction(async (tx) => {
      const r = db.doc(`smsIdem/${key}`), d = await tx.get(r);
      if (d.exists && nowMs - Number(d.get("atMs")) < 60_000) return false;
      tx.set(r, { atMs: nowMs, country: c.code, expireAt: Timestamp.fromMillis(nowMs + 86_400_000) });
      return true;
    }).catch(() => true);
    if (!fresh) return { ok: true, provider: "duplicate-suppressed", duplicate: true, country: c.code };
  }
  if (!test) {
    const [m, d] = await Promise.all([db.doc(`smsUsage/${c.code}_${month(nowMs)}`).get(), db.doc(`smsUsage/${c.code}_${dayKey(nowMs)}`).get()]);
    const lim = limitProblem({ dayMessages: Number(d.get("messages") ?? 0), monthSpendMinor: Number(m.get("spendMinor") ?? 0) }, cfg, segs);
    if (lim) { logger.warn("country sms limit", { country: c.code, lim }); return { ok: false, provider: "none", error: lim, country: c.code }; }
  }
  const { getProvider, recordHealth, smsalaMayCarry } = await import("../rails/store");
  const { mayRepeat, viaProvider } = await import("../rails/sms");
  const chain = [cfg.primary, cfg.autoFailover !== false ? cfg.backup : null].filter(Boolean) as string[];
  let last: CountrySmsResult = { ok: false, provider: "none", error: "no_provider", country: c.code };
  let maybeSent: CountrySmsResult | null = null;
  for (const chosen of chain) {
    let pid = chosen, p = pid === "env" ? "env" as const : await getProvider(pid).catch(() => null);
    // SMSala only carries what it has confirmed for the network. Anything else goes through Beem, with Beem's own sender.
    const held = !!p && p !== "env" && p.type === "smsala" && c.code === HOME_COUNTRY && !(await smsalaMayCarry(to, meta.eventType));
    if (held) { if (chain.includes("env")) continue; pid = "env"; p = "env"; }
    if (!p || (p !== "env" && p.kind !== "sms")) { last = { ok: false, provider: pid, error: "provider_unavailable", country: c.code }; continue; }
    for (let attempt = 1; attempt <= Math.max(1, Math.min(3, cfg.retry?.maxAttempts ?? 1)); attempt++) {
      const r = await viaProvider(p, { to, text, eventType: meta.eventType, referenceId: meta.referenceId, sensitive: meta.sensitive }, held ? "" : cfg.senderId, c.country?.callingCode || "260");
      const cost = r.ok ? segs * (cfg.pricing?.perSegmentMinor ?? 0) : 0;
      await recordHealth(p === "env" ? "env_sms" : p.id, r.ok, r.error);
      await logAttempt(c.code, to, meta, pid, attempt, r.ok, r.error, segs, cost, cfg.pricing?.currency ?? "", nowMs);
      last = { ...r, providerId: pid, country: c.code };
      if (r.ok) return last;
      if (r.unconfirmed) maybeSent = last;
      // It may already have gone: only a sign-up code (the same code again) may be repeated.
      if (r.unconfirmed && !mayRepeat(meta.eventType)) return last;
      if (!r.unconfirmed && !transient(r.error)) break;
    }
  }
  return maybeSent ?? last;
}

async function logAttempt(cc: string, to: string, meta: Meta, providerId: string, attempt: number, ok: boolean, error: string | undefined, segs: number, cost: number, currency: string, nowMs: number) {
  const inc = FieldValue.increment;
  const p = providerId.replace(/[^\w-]/g, "_");
  const usage = { country: cc, currency, messages: inc(ok ? 1 : 0), segments: inc(ok ? segs : 0), spendMinor: inc(cost), failures: inc(ok ? 0 : 1),
    [`byProvider.${p}.sent`]: inc(ok ? 1 : 0), [`byProvider.${p}.failed`]: inc(ok ? 0 : 1), [`byProvider.${p}.spendMinor`]: inc(cost) };
  await Promise.all([
    db.collection("smsAttempts").add({ country: cc, to: to.replace(/\d(?=\d{3})/g, "•"), eventType: meta.eventType ?? "NOTICE", referenceId: meta.referenceId ?? null, providerId, attempt, ok,
      error: error ?? null, segments: segs, costMinor: cost, currency, atMs: nowMs, expireAt: Timestamp.fromMillis(nowMs + 180 * 86_400_000) }),
    // Firestore treats dotted keys in update() as paths; set+merge needs nested objects, so update and create on first use.
    db.doc(`smsUsage/${cc}_${month(nowMs)}`).update(usage).catch(() => db.doc(`smsUsage/${cc}_${month(nowMs)}`).set({ country: cc, month: month(nowMs) }, { merge: true }).then(() => db.doc(`smsUsage/${cc}_${month(nowMs)}`).update(usage))),
    db.doc(`smsUsage/${cc}_${dayKey(nowMs)}`).set({ country: cc, day: dayKey(nowMs), messages: inc(ok ? 1 : 0), expireAt: Timestamp.fromMillis(nowMs + 40 * 86_400_000) }, { merge: true }),
  ]).catch((e) => logger.warn("sms usage log failed", String(e)));
}

/* ------------------------------------------------------------------ payments */

export type PaymentRouteDecision = { use: "global" } | { use: "refuse"; reason: string } | { use: "country"; country: string; callingCode: string; order: { providerId: string; minMinor: number; maxMinor: number }[]; autoFailover: boolean };

/**
 * Which gateways serve a payment to/from this number. Zambia uses the existing route unless a Super Admin turned on
 * Zambia's country routing. Other countries need their own enabled routing; nothing falls back to Zambian Lipila.
 */
export async function paymentRouteFor(msisdn: string, amountMinor?: number, currency = "ZMW"): Promise<PaymentRouteDecision> {
  const c = await countryOf(msisdn).catch(() => null);
  if (!c) return currency === "ZMW" ? { use: "global" } : { use: "refuse", reason: `Payments in ${currency} aren't available for this number.` };
  const cfg = await paymentConfig(c.code).catch(() => null);
  // The existing (Zambian) route only ever takes kwacha.
  if (!cfg?.routingEnabled) return c.code === HOME_COUNTRY && currency === "ZMW" ? { use: "global" } : { use: "refuse", reason: c.code === HOME_COUNTRY ? `Payments in ${currency} aren't available in ZM.` : `Payments aren't set up for ${c.code}.` };
  if (c.country && !["pilot", "active"].includes(c.country.operatingStatus)) return { use: "refuse", reason: `${c.code} isn't operating yet.` };
  // Never charge an amount through a gateway that doesn't take its currency (a kwacha price isn't a Malawi kwacha price).
  let order = gatewayOrder(cfg).filter((g) => g.mode === "production" && g.currencies.includes(currency));
  if (!order.length) return { use: "refuse", reason: `Payments in ${currency} aren't available for ${c.code} numbers.` };
  if (amountMinor != null) order = order.filter((g) => withinLimits(g, amountMinor));
  if (!order.length) return { use: "refuse", reason: amountMinor != null ? "The amount is outside every gateway's limits." : "No production gateway is enabled." };
  return { use: "country", country: c.code, callingCode: c.country?.callingCode || "260", order: order.map((g) => ({ providerId: g.providerId, minMinor: g.minMinor, maxMinor: g.maxMinor })), autoFailover: cfg.autoFailover !== false };
}
