/**
 * Transactional SMS for SeloNaChipa, sent through the shared Beem module (BEEM-OTP-001, Module 2).
 * SMS_PROVIDER=beem (default) sends via Beem; SMS_PROVIDER=log only logs (emulator / staging without credit).
 * Prefer sendTemplate(): bodies come from server-side templates (beem/sms-templates.ts).
 */
import { logger } from "firebase-functions/v2";
import { SMS_PROVIDER } from "./config";
import { smsService } from "./beem";
import { SMS_TEMPLATES, redactBody, type SmsTemplate } from "./beem/sms-templates";

export interface SmsResult { ok: boolean; provider: string; messageId?: string; error?: string;
  /** Not accepted, but it may already have been sent (e.g. a timeout). Don't send it again and don't tell the user it failed. */ unconfirmed?: boolean }
export const redact = redactBody;

/** Test hook: lets integration tests capture outgoing SMS without a gateway. */
export const smsTestSink: { to: string; text: string; eventType?: string }[] | null = process.env.SELO_SMS_SINK === "1" ? [] : null;

export interface SmsMeta { eventType?: string; referenceId?: string; sensitive?: boolean }

export async function sendSms(to: string, text: string, meta: SmsMeta = {}): Promise<SmsResult> {
  const zambian = /^\+?260(9[567]|7[567])\d{7}$/.test(to);
  if (smsTestSink && zambian) { smsTestSink.push({ to, text, eventType: meta.eventType }); return { ok: true, provider: "test" }; }
  // Phase 8: the recipient's country setup (providers, sender ID, limits, cost). null = none applies → the route below, as before.
  const country = await (await import("./country/routing")).countrySendSms(to, text, meta).catch((e) => { logger.warn("country sms failed", String(e)); return null; });
  if (country) return { ok: country.ok, provider: country.provider, error: country.error, ...(country.unconfirmed ? { unconfirmed: true } : {}) };
  if (!zambian) return { ok: false, provider: "none", error: "invalid_number" };
  let provider = "beem";
  try { provider = SMS_PROVIDER.value() || "beem"; } catch { /* params unavailable outside functions runtime */ }
  if (provider === "log") {
    logger.info("sms (log provider)", { to: to.slice(0, 7) + "•••", eventType: meta.eventType, text: redact(text) });
    return { ok: true, provider: "log" };
  }
  // The SMS provider chosen in the back office (with its fallback); deployment Beem when none is chosen.
  const routed = await (await import("./rails/sms")).railSendSms({ to, text, eventType: meta.eventType, referenceId: meta.referenceId, sensitive: meta.sensitive }).catch(() => null);
  if (routed) return { ok: routed.ok, provider: routed.provider, messageId: routed.requestId, error: routed.error, ...(routed.unconfirmed ? { unconfirmed: true } : {}) };
  const r = await smsService.send({ to, message: text, eventType: meta.eventType ?? "NOTICE", referenceId: meta.referenceId, sensitive: meta.sensitive });
  return { ok: r.success, provider: "beem", error: r.error };
}

/** Sends one of the predefined templates (the only way app events should send SMS). */
export function sendTemplate<T extends SmsTemplate>(template: T, to: string | null | undefined, args: Parameters<(typeof SMS_TEMPLATES)[T]>, referenceId?: string) {
  if (!to) return Promise.resolve({ ok: false, provider: "none", error: "no_number" } as SmsResult);
  const fn = SMS_TEMPLATES[template] as (...a: unknown[]) => string;
  // A country may word a template its own way (Phase 8); otherwise the default text.
  return import("./country/routing").then((m) => m.countryTemplateText(to, template, args as unknown[])).catch(() => null)
    // A wording too long for one message could lose its end (where a code may be): use the default instead.
    .then((own) => sendSms(to, own && own.length <= 459 ? own : fn(...args), { eventType: template, referenceId }));
}
