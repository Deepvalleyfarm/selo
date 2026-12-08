/**
 * SMS rail: transactional SMS (and sign-up codes) go out through the SMS provider chosen in the back office.
 *   type "beem"         — Beem with credentials / sender ID saved in the back office
 *   type "generic_rest" — any SMS gateway described by data (URL, auth, body template, success check)
 *   none chosen         — Beem from the deployment settings (as before)
 * If the primary provider fails, the fallback provider (if set) is tried, so a gateway outage doesn't stop OTPs.
 */
import { FieldValue } from "firebase-admin/firestore";
import { db } from "../config";
import { BeemSmsService } from "../beem/beem-sms.service";
import { beemConfig } from "../beem/beem.config";
import { SENSITIVE_EVENTS, redactBody } from "../beem/sms-templates";
import { formatMsisdn, getPath, renderBody, renderString, type Vars } from "./rails-core";
import { getProvider, healthId, recordHealth, routeFor, type Pick, type RailProvider } from "./store";

export interface RailSms { to: string; text: string; eventType?: string; referenceId?: string; sensitive?: boolean; /** recipient country (default Zambia, 260) */ callingCode?: string }
export interface RailSmsResult { ok: boolean; provider: string; error?: string; requestId?: string; /** "env" or the railProviders id */ providerId?: string }

let fetchImpl: typeof fetch = (...a) => fetch(...a);
export function _setSmsRailTransport(f: typeof fetch) { fetchImpl = f; }

async function viaBeem(p: RailProvider, m: RailSms): Promise<RailSmsResult> {
  const { beemStore } = await import("../beem");
  const svc = new BeemSmsService(beemStore, () => ({ ...beemConfig(), apiKey: p.secrets.apiKey ?? "", secretKey: p.secrets.apiSecret ?? "",
    senderId: p.config.senderId || beemConfig().senderId, smsBaseUrl: p.config.baseUrl || beemConfig().smsBaseUrl }));
  const r = await svc.send({ to: m.to, message: m.text, eventType: m.eventType ?? "NOTICE", referenceId: m.referenceId, sensitive: m.sensitive });
  return { ok: r.success, provider: p.name, error: r.error, requestId: r.requestId };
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
  let ok = false, error: string | undefined;
  try {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 15_000);
    const res = await fetchImpl(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: ctl.signal }).finally(() => clearTimeout(t));
    const raw = await res.json().catch(() => ({}));
    const flag = o.okPath ? getPath(raw, o.okPath) : undefined;
    ok = res.ok && (o.okPath ? (o.okValues ?? ["true", "success", "sent", "100", "0"]).map((x: string) => String(x).toLowerCase()).includes(String(flag).toLowerCase()) : true);
    if (!ok) error = `HTTP ${res.status}${flag != null ? ` (${String(flag).slice(0, 40)})` : ""}`;
  } catch (e) { error = `network: ${String((e as Error).message ?? e).slice(0, 80)}`; }
  await db.collection("sms_logs").add({ msisdn: vars.to, event_type: m.eventType ?? "NOTICE", reference_id: m.referenceId ?? null, application: "selonachipa", provider: p.name,
    message_body: m.sensitive || SENSITIVE_EVENTS.has(m.eventType ?? "") ? redactBody(m.text) : m.text, success: ok, error_detail: error ?? null, created_at: FieldValue.serverTimestamp() }).catch(() => undefined);
  return { ok, provider: p.name, error };
}

const sendWith = (p: RailProvider, m: RailSms) => p.type === "beem" ? viaBeem(p, m) : viaGeneric(p, m);

/**
 * Phase 8: send with a given provider using a country's sender ID ("env" = deployment Beem). The country's calling code
 * is added to Beem's accepted codes so the number is not rejected as foreign.
 */
export async function viaProvider(p: Pick, m: RailSms, senderId: string, callingCode: string): Promise<RailSmsResult> {
  const codes = (base: string[]) => [...new Set([...base, callingCode.replace(/\D/g, "")])];
  if (p === "env") {
    const { beemStore } = await import("../beem");
    const svc = new BeemSmsService(beemStore, () => ({ ...beemConfig(), senderId: senderId || beemConfig().senderId, countryCodes: codes(beemConfig().countryCodes) }));
    const r = await svc.send({ to: m.to, message: m.text, eventType: m.eventType ?? "NOTICE", referenceId: m.referenceId, sensitive: m.sensitive });
    return { ok: r.success, provider: "beem", error: r.error, requestId: r.requestId };
  }
  const q: RailProvider = { ...p, config: { ...p.config, senderId: senderId || p.config.senderId } };
  if (q.type !== "beem") return viaGeneric(q, { ...m, callingCode });
  const { beemStore } = await import("../beem");
  const svc = new BeemSmsService(beemStore, () => ({ ...beemConfig(), apiKey: q.secrets.apiKey ?? "", secretKey: q.secrets.apiSecret ?? "", senderId: q.config.senderId || beemConfig().senderId,
    smsBaseUrl: q.config.baseUrl || beemConfig().smsBaseUrl, countryCodes: codes(beemConfig().countryCodes) }));
  const r = await svc.send({ to: m.to, message: m.text, eventType: m.eventType ?? "NOTICE", referenceId: m.referenceId, sensitive: m.sensitive });
  return { ok: r.success, provider: q.name, error: r.error, requestId: r.requestId };
}

/** True when an SMS provider other than deployment Beem is in use (sign-up codes can then go out without Beem). */
export async function smsRailActive() { const r = await routeFor("sms").catch(() => null); return !!r && (r.active !== "env" || (r.backup !== null && r.backup !== "env")); }

/**
 * Through the active SMS provider; if it fails, the backup. null = deployment Beem is active and no backup is set
 * (the caller sends with Beem as before). When deployment Beem is active with a custom backup, Beem is tried first.
 */
export async function railSendSms(m: RailSms): Promise<RailSmsResult | null> {
  const route = await routeFor("sms").catch(() => null);
  if (!route || (route.active === "env" && !route.backup)) return null;
  const send = async (p: Pick): Promise<RailSmsResult> => ({ ...(await sendRaw(p)), providerId: p === "env" ? "env" : p.id });
  const sendRaw = async (p: Pick): Promise<RailSmsResult> => {
    if (p === "env") { const { smsService } = await import("../beem"); const r = await smsService.send({ to: m.to, message: m.text, eventType: m.eventType ?? "NOTICE", referenceId: m.referenceId, sensitive: m.sensitive });
      return { ok: r.success, provider: "beem", error: r.error, requestId: r.requestId }; }
    return sendWith(p, m);
  };
  const r = await send(route.active);
  await recordHealth(healthId("sms", route.active), r.ok, r.error);
  if (r.ok || !route.backup || !route.autoFailover) return r;
  const b = await send(route.backup);
  await recordHealth(healthId("sms", route.backup), b.ok, b.error);
  return b;
}

export interface SmsRoute { id: string; label: string; send: (m: RailSms) => Promise<RailSmsResult> }
/**
 * Every route a sign-up code can be re-sent through when the network didn't deliver it: the active and backup providers,
 * deployment Beem, the other enabled SMS providers saved in the back office, then Beem with alternate sender IDs.
 */
export async function smsRoutes(): Promise<SmsRoute[]> {
  const route = await routeFor("sms").catch(() => null);
  const pid = (p: Pick | null | undefined) => (!p ? null : p === "env" ? "env" : p.id);
  const others = ((await db.collection("railProviders").where("kind", "==", "sms").get().catch(() => null))?.docs ?? [])
    .filter((d) => d.get("status") !== "disabled").map((d) => d.id);
  const out: SmsRoute[] = [];
  for (const id of [...new Set([pid(route?.active), pid(route?.backup), "env", ...others].filter(Boolean) as string[])]) {
    if (id === "env") {
      out.push({ id, label: "Beem", send: async (m) => { const { smsService } = await import("../beem"); const r = await smsService.send({ to: m.to, message: m.text, eventType: m.eventType ?? "NOTICE", referenceId: m.referenceId, sensitive: m.sensitive });
        return { ok: r.success, provider: "beem", error: r.error, requestId: r.requestId, providerId: "env" }; } });
      continue;
    }
    const p = await getProvider(id).catch(() => null);
    if (p && p.kind === "sms") out.push({ id, label: p.name, send: async (m) => ({ ...(await sendWith(p, m)), providerId: id }) });
  }
  const { beemStore } = await import("../beem");
  for (const sid of beemConfig().altSenderIds ?? []) {
    const svc = new BeemSmsService(beemStore, () => ({ ...beemConfig(), senderId: sid }));
    out.push({ id: `env:${sid}`, label: `Beem (${sid})`, send: async (m) => { const r = await svc.send({ to: m.to, message: m.text, eventType: m.eventType ?? "NOTICE", referenceId: m.referenceId, sensitive: m.sensitive });
      return { ok: r.success, provider: `beem:${sid}`, error: r.error, requestId: r.requestId, providerId: `env:${sid}` }; } });
  }
  return out;
}
