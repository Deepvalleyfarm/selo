/**
 * SMS rail: transactional SMS (and sign-up codes) go out through the SMS provider chosen in the back office.
 *   type "beem"         — Beem with credentials / sender ID saved in the back office
 *   type "generic_rest" — any SMS gateway described by data (URL, auth, body template, success check)
 *   type "smsala"       — SMSala (smsala/): message types, message IDs and delivery reports; Zambian numbers only
 *   none chosen         — Beem from the deployment settings (as before)
 * If the active provider definitely refuses a message, the backup (if set, with automatic failover on) is tried. A
 * timeout is not a refusal: the message may already have gone, so it is "unconfirmed" and not sent again. Sign-up codes
 * are the one exception, because the same code arriving twice does no harm.
 */
import { FieldValue } from "firebase-admin/firestore";
import { db } from "../config";
import { BeemSmsService } from "../beem/beem-sms.service";
import { beemConfig } from "../beem/beem.config";
import { SENSITIVE_EVENTS, redactBody } from "../beem/sms-templates";
import { formatMsisdn, getPath, neverSent, renderBody, renderString, type Vars } from "./rails-core";
import { getProvider, getProviderAnyStatus, healthId, recordHealth, smsRouteFor, smsalaMayCarry, type Pick, type RailProvider } from "./store";

export interface RailSms { to: string; text: string; eventType?: string; referenceId?: string; sensitive?: boolean; /** recipient country (default Zambia, 260) */ callingCode?: string }
export interface RailSmsResult { ok: boolean; provider: string; error?: string; requestId?: string; /** "env" or the railProviders id */ providerId?: string;
  /** Not accepted, but it may already have been sent. Never treat this as a refusal. */ unconfirmed?: boolean;
  /** smsMessages id (SMSala). */ messageRef?: string; /** Every provider this message was given to. */ tried?: string[] }

let fetchImpl: typeof fetch = (...a) => fetch(...a);
export function _setSmsRailTransport(f: typeof fetch) { fetchImpl = f; }

async function viaBeem(p: RailProvider, m: RailSms): Promise<RailSmsResult> {
  const { beemStore } = await import("../beem");
  const svc = new BeemSmsService(beemStore, () => ({ ...beemConfig(), apiKey: p.secrets.apiKey ?? "", secretKey: p.secrets.apiSecret ?? "",
    senderId: p.config.senderId || beemConfig().senderId, smsBaseUrl: p.config.baseUrl || beemConfig().smsBaseUrl }));
  const r = await svc.send({ to: m.to, message: m.text, eventType: m.eventType ?? "NOTICE", referenceId: m.referenceId, sensitive: m.sensitive, safeRetry: !mayRepeat(m.eventType) });
  return { ok: r.success, provider: p.name, error: r.error, requestId: r.requestId, unconfirmed: r.unconfirmed };
}

/** Generic gateway: ops.send = { method, path, body, okPath?, okValues? }; auth like the payment rail. */
export async function viaGeneric(p: RailProvider, m: RailSms, dryRun = false): Promise<RailSmsResult & { request?: unknown }> {
  const c = p.config, o = c.ops?.send ?? {};
  const vars: Vars = { to: formatMsisdn(m.to, c.msisdnFormat, m.callingCode), message: m.text.slice(0, 459), senderId: c.senderId ?? "", reference: m.referenceId ?? "" };
  for (const [k, x] of Object.entries((c.variables ?? {}) as Record<string, string>)) vars[`var.${k}`] = x;
  for (const [k, x] of Object.entries(p.secrets)) vars[`secret.${k}`] = x;
  const url = `${String(c.baseUrl ?? "").replace(/\/+$/, "")}${String(renderString(o.path ?? "", vars))}`;
  const method = String(o.method || "POST").toUpperCase();
  const body = method === "GET" ? undefined : renderBody(o.body ?? { to: "{{to}}", message: "{{message}}", from: "{{senderId}}" }, vars);
  const headers: Record<string, string> = { accept: "application/json", "content-type": "application/json" };
  const a = c.auth ?? {};
  if (a.type === "bearer") headers.authorization = `Bearer ${p.secrets.apiKey ?? ""}`;
  else if (a.type === "basic") headers.authorization = `Basic ${Buffer.from(`${p.secrets.apiKey ?? ""}:${p.secrets.apiSecret ?? ""}`).toString("base64")}`;
  else if (a.type === "header" && a.header) headers[String(a.header).toLowerCase()] = String(renderString(a.value || "{{secret.apiKey}}", vars));
  if (dryRun) return { ok: true, provider: p.name, request: { method, url, body: JSON.parse(JSON.stringify(body ?? null).replace(new RegExp(Object.values(p.secrets).filter(Boolean).map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") || "$^", "g"), "••••")) } };
  if (!o.path && !c.baseUrl) return { ok: false, provider: p.name, error: "not configured" };
  let ok = false, error: string | undefined, unconfirmed = false;
  const ctl = new AbortController();
  try {
    const t = setTimeout(() => ctl.abort(), 15_000);
    const res = await fetchImpl(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: ctl.signal }).finally(() => clearTimeout(t));
    let readable = true;
    const raw = await res.json().catch(() => { readable = false; return {}; });
    const flag = o.okPath ? getPath(raw, o.okPath) : undefined;
    ok = res.ok && (o.okPath ? (o.okValues ?? ["true", "success", "sent", "100", "0"]).map((x: string) => String(x).toLowerCase()).includes(String(flag).toLowerCase()) : true);
    if (!ok) error = `HTTP ${res.status}${flag != null ? ` (${String(flag).slice(0, 40)})` : ""}`;
    unconfirmed = !ok && (res.ok ? !readable : res.status === 408 || (res.status >= 500 && res.status !== 503));
  } catch (e) { error = `network: ${String((e as Error).message ?? e).slice(0, 80)}`; unconfirmed = ctl.signal.aborted || !neverSent(e); }
  await db.collection("sms_logs").add({ msisdn: vars.to, event_type: m.eventType ?? "NOTICE", reference_id: m.referenceId ?? null, application: "selonachipa", provider: p.name,
    message_body: m.sensitive || SENSITIVE_EVENTS.has(m.eventType ?? "") ? redactBody(m.text) : m.text, success: ok, error_detail: error ?? null, created_at: FieldValue.serverTimestamp() }).catch(() => undefined);
  return { ok, provider: p.name, error, ...(unconfirmed ? { unconfirmed } : {}) };
}

export const sendWith = async (p: RailProvider, m: RailSms): Promise<RailSmsResult> =>
  p.type === "beem" ? viaBeem(p, m) : p.type === "smsala" ? (await import("../smsala/messages")).viaSmsala(p, m) : viaGeneric(p, m);

async function viaDeploymentBeem(m: RailSms): Promise<RailSmsResult> {
  const { smsService } = await import("../beem");
  const r = await smsService.send({ to: m.to, message: m.text, eventType: m.eventType ?? "NOTICE", referenceId: m.referenceId, sensitive: m.sensitive, safeRetry: !mayRepeat(m.eventType) });
  return { ok: r.success, provider: "beem", error: r.error, requestId: r.requestId, unconfirmed: r.unconfirmed };
}
/** Through one given provider ("env" = deployment Beem). Never throws: an unexpected problem is unconfirmed. */
export async function sendThrough(p: Pick, m: RailSms): Promise<RailSmsResult> {
  const id = p === "env" ? "env" : p.id;
  const r = await (p === "env" ? viaDeploymentBeem(m) : sendWith(p, m)).catch((e): RailSmsResult => ({ ok: false, unconfirmed: true, provider: p === "env" ? "beem" : p.name, error: `unexpected: ${String(e?.message ?? e).slice(0, 80)}` }));
  return { ...r, providerId: id, tried: [id] };
}
/** The same code may be sent again after a timeout; nothing else may. */
export const mayRepeat = (eventType: string | undefined) => eventType === "OTP_REQUESTED";

/**
 * Phase 8: send with a given provider using a country's sender ID ("env" = deployment Beem). The country's calling code
 * is added to Beem's accepted codes so the number is not rejected as foreign.
 */
export async function viaProvider(p: Pick, m: RailSms, senderId: string, callingCode: string): Promise<RailSmsResult> {
  const codes = (base: string[]) => [...new Set([...base, callingCode.replace(/\D/g, "")])];
  if (p === "env") {
    const { beemStore } = await import("../beem");
    const svc = new BeemSmsService(beemStore, () => ({ ...beemConfig(), senderId: senderId || beemConfig().senderId, countryCodes: codes(beemConfig().countryCodes) }));
    const r = await svc.send({ to: m.to, message: m.text, eventType: m.eventType ?? "NOTICE", referenceId: m.referenceId, sensitive: m.sensitive, safeRetry: !mayRepeat(m.eventType) });
    return { ok: r.success, provider: "beem", error: r.error, requestId: r.requestId, unconfirmed: r.unconfirmed };
  }
  // SMSala always uses its own sender ID (never the country's), and is set up for Zambian numbers only.
  if (p.type === "smsala") {
    if (callingCode.replace(/\D/g, "") !== "260") return { ok: false, provider: p.name, error: "SMSala is set up for Zambian numbers only" };
    if (!(await smsalaMayCarry(m.to, m.eventType))) return { ok: false, provider: p.name, error: "SMSala isn't confirmed for this message on this network" };
    return sendWith(p, m);
  }
  const q: RailProvider = { ...p, config: { ...p.config, senderId: senderId || p.config.senderId } };
  if (q.type !== "beem") return viaGeneric(q, { ...m, callingCode });
  const { beemStore } = await import("../beem");
  const svc = new BeemSmsService(beemStore, () => ({ ...beemConfig(), apiKey: q.secrets.apiKey ?? "", secretKey: q.secrets.apiSecret ?? "", senderId: q.config.senderId || beemConfig().senderId,
    smsBaseUrl: q.config.baseUrl || beemConfig().smsBaseUrl, countryCodes: codes(beemConfig().countryCodes) }));
  const r = await svc.send({ to: m.to, message: m.text, eventType: m.eventType ?? "NOTICE", referenceId: m.referenceId, sensitive: m.sensitive, safeRetry: !mayRepeat(m.eventType) });
  return { ok: r.success, provider: q.name, error: r.error, requestId: r.requestId, unconfirmed: r.unconfirmed };
}

/** True when an SMS provider other than deployment Beem is in use for this number's sign-up codes (sign-up codes can then go out without Beem). */
export async function smsRailActive(msisdn = "") { const r = await smsRouteFor(msisdn, "OTP_REQUESTED").catch(() => null); return !!r && (r.active !== "env" || (r.backup !== null && r.backup !== "env")); }

const isBeem = (p: Pick | null) => p === "env" || p?.type === "beem";
/** Whether Beem is this number's gateway for sign-up codes, and whether its own OTP service may be used (active, or the backup with failover on). */
export async function beemRole(msisdn = ""): Promise<{ active: boolean; allowed: boolean }> {
  const r = await smsRouteFor(msisdn, "OTP_REQUESTED").catch(() => null);
  const active = !r || isBeem(r.active);
  return { active, allowed: active || (r!.autoFailover && isBeem(r!.backup)) };
}

/**
 * Through the gateway for this message and number (store smsRouteFor); if it refuses the message, the backup. null = deployment Beem is active and no backup
 * is set (the caller sends with Beem as before). When deployment Beem is active with a custom backup, Beem is tried first.
 */
export async function railSendSms(m: RailSms): Promise<RailSmsResult | null> {
  const route = await smsRouteFor(m.to, m.eventType).catch(() => null);
  if (!route || (route.active === "env" && !route.backup)) return null;
  const r = await sendThrough(route.active, m);
  await recordHealth(healthId("sms", route.active), r.ok, r.error);
  if (r.ok || !route.backup || !route.autoFailover || (r.unconfirmed && !mayRepeat(m.eventType))) return r;
  const b = await sendThrough(route.backup, m);
  await recordHealth(healthId("sms", route.backup), b.ok, b.error);
  const tried = [...r.tried!, ...b.tried!];
  // The backup refused it too, but the first one may still arrive.
  return b.ok || b.unconfirmed || !r.unconfirmed ? { ...b, tried } : { ...r, tried };
}

/** Delivery of a message, asked from the provider that sent it. "beem" = deployment Beem (the OTP service asks it); null = no report available. */
export async function railDelivery(q: { providerId: string; msisdn: string; requestId?: string | null; messageRef?: string | null }): Promise<{ state: "delivered" | "failed" | "pending"; raw: string } | "beem" | null> {
  if (q.providerId === "env" || q.providerId.startsWith("env:")) return "beem";
  const p = await getProviderAnyStatus(q.providerId).catch(() => null);
  if (p?.type === "smsala") return q.messageRef ? (await import("../smsala/messages")).smsalaDeliveryState(q.messageRef) : null;
  return p?.type === "beem" ? "beem" : null;
}

export interface SmsRoute { id: string; label: string; send: (m: RailSms) => Promise<RailSmsResult> }
/**
 * Every route a sign-up code can be re-sent through when the network didn't deliver it. "Active" is this number's gateway for sign-up codes.
 *   Beem active: the active and backup providers, deployment Beem, the other enabled SMS providers saved in the back
 *   office, then Beem with alternate sender IDs. SMSala is only used if it was chosen as the backup.
 *   Another gateway active: only that gateway and the backup, and the backup only with automatic failover on.
 */
export async function smsRoutes(msisdn = ""): Promise<SmsRoute[]> {
  const route = await smsRouteFor(msisdn, "OTP_REQUESTED").catch(() => null);
  const pid = (p: Pick | null | undefined) => (!p ? null : p === "env" ? "env" : p.id);
  const through = (id: string, label: string, p: Pick): SmsRoute => ({ id, label, send: (m) => sendThrough(p, m) });
  const named = (p: Pick) => through(pid(p)!, p === "env" ? "Beem" : p.name, p);
  if (route && !isBeem(route.active)) return [route.active, ...(route.backup && route.autoFailover ? [route.backup] : [])].map(named);
  const others = ((await db.collection("railProviders").where("kind", "==", "sms").get().catch(() => null))?.docs ?? [])
    .filter((d) => d.get("status") !== "disabled" && d.get("type") !== "smsala").map((d) => d.id);
  const backup = route?.backup && (route.backup === "env" || route.backup.type !== "smsala" || route.autoFailover) ? route.backup : null;
  const out: SmsRoute[] = [];
  for (const id of [...new Set([pid(route?.active), pid(backup), "env", ...others].filter(Boolean) as string[])]) {
    if (id === "env") { out.push(named("env")); continue; }
    const p = await getProvider(id).catch(() => null);
    if (p && p.kind === "sms") out.push(named(p));
  }
  const { beemStore } = await import("../beem");
  for (const sid of beemConfig().altSenderIds ?? []) {
    const svc = new BeemSmsService(beemStore, () => ({ ...beemConfig(), senderId: sid }));
    out.push({ id: `env:${sid}`, label: `Beem (${sid})`, send: async (m) => { const r = await svc.send({ to: m.to, message: m.text, eventType: m.eventType ?? "NOTICE", referenceId: m.referenceId, sensitive: m.sensitive });
      return { ok: r.success, provider: `beem:${sid}`, error: r.error, requestId: r.requestId, unconfirmed: r.unconfirmed, providerId: `env:${sid}` }; } });
  }
  return out;
}
