/**
 * Email rail: transactional email through the email provider chosen in the back office (Payment, SMS & email
 * providers). Provider-agnostic: any email API is described by data (URL, auth, body template, success check), the same
 * way as the generic SMS gateway. There is no built-in provider: until a Super Admin adds one and makes it active, email
 * is OFF — sendEmail returns { ok: false, error: "email_not_configured" } and nothing leaves the platform.
 *   railProviders/{id}  { kind: "email", type: "generic_rest", config: { baseUrl, from, fromName, replyTo, auth, ops.send } }
 *   railsConfig/email   { active, backup, autoFailover } — "env" (the default) means no provider: email off
 *   email_logs/{id}     every attempt (address masked, no body for sensitive events)
 */
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { db } from "../config";
import { getPath, renderBody, renderString, type Vars } from "./rails-core";
import { getProvider, healthId, recordHealth, routeFor, type Pick, type RailProvider } from "./store";

/** A file sent with the email. Providers receive [{ filename, content (base64), type }] wherever their body template has "{{attachments}}". */
export interface EmailAttachment { filename: string; contentType: string; base64: string }
export interface EmailMessage { to: string | string[]; subject: string; text: string; html?: string; eventType?: string; referenceId?: string; sensitive?: boolean; attachments?: EmailAttachment[];
  /** Sender for this message (e.g. admin@selonachipa.com as "SeloNaChipa Partnership Team"); the provider must allow it. Defaults to the provider's sender. */
  from?: string; fromName?: string; replyTo?: string }
export interface EmailResult { ok: boolean; provider: string; error?: string; providerId?: string; skipped?: boolean; attached?: boolean }

let fetchImpl: typeof fetch = (...a) => fetch(...a);
export function _setEmailTransport(f: typeof fetch) { fetchImpl = f; }

const ADDRESS = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[a-z]{2,}$/i;
/** Valid, de-duplicated, lower-cased recipient addresses (at most 20). Pure. */
export function cleanRecipients(to: string | string[] | null | undefined): string[] {
  const list = (Array.isArray(to) ? to : [to]).map((x) => String(x ?? "").trim().toLowerCase()).filter((x) => ADDRESS.test(x));
  return [...new Set(list)].slice(0, 20);
}
/** jane@example.com → j•••@example.com (for logs). Pure. */
export const maskEmail = (e: string) => e.replace(/^(.)[^@]*@/, "$1•••@");
/** Plain text → minimal safe HTML (escaped, line breaks kept). Pure. */
export function textToHtml(text: string) {
  const esc = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  return `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5;color:#1b1b1b">${esc.split(/\n{2,}/).map((p) => `<p>${p.replace(/\n/g, "<br>")}</p>`).join("")}</div>`;
}

/** The request a generic email provider is sent (exported for the back office preview). */
export function emailRequest(p: RailProvider, m: EmailMessage, to: string[]) {
  const c = p.config, o = c.ops?.send ?? {};
  const vars: Vars = { to: to.join(","), toFirst: to[0] ?? "", subject: m.subject.slice(0, 200), text: m.text.slice(0, 20_000), html: (m.html ?? textToHtml(m.text)).slice(0, 100_000),
    toList: "\u0000SELO_TOLIST\u0000", attachments: "\u0000SELO_ATTACH\u0000", from: m.from ?? c.from ?? "", fromName: m.fromName ?? c.fromName ?? "SeloNaChipa", replyTo: m.replyTo ?? c.replyTo ?? m.from ?? c.from ?? "", reference: m.referenceId ?? "" };
  for (const [k, x] of Object.entries((c.variables ?? {}) as Record<string, string>)) vars[`var.${k}`] = x;
  for (const [k, x] of Object.entries(p.secrets)) vars[`secret.${k}`] = x;
  const url = `${String(c.baseUrl ?? "").replace(/\/+$/, "")}${String(renderString(o.path ?? "", vars))}`;
  const method = String(o.method || "POST").toUpperCase();
  const files = (m.attachments ?? []).map((a) => ({ filename: a.filename, content: a.base64, type: a.contentType }));
  let body = renderBody(o.body ?? { from: "{{fromName}} <{{from}}>", to: "{{to}}", subject: "{{subject}}", text: "{{text}}", html: "{{html}}", ...(files.length ? { attachments: "{{attachments}}" } : {}) }, vars) as any;
  // A body field "{{toList}}" becomes the recipients as an array (many APIs want ["a@x", "b@y"]); "{{attachments}}" the files.
  let json = JSON.stringify(body ?? null);
  const attached = files.length > 0 && json.includes("\\u0000SELO_ATTACH\\u0000");
  json = json.replace(/"\\u0000SELO_TOLIST\\u0000"/g, JSON.stringify(to)).replace(/"\\u0000SELO_ATTACH\\u0000"/g, JSON.stringify(files));
  body = JSON.parse(json);
  const headers: Record<string, string> = { accept: "application/json", "content-type": "application/json" };
  const a = c.auth ?? {};
  if (a.type === "bearer") headers.authorization = `Bearer ${p.secrets.apiKey ?? ""}`;
  else if (a.type === "basic") headers.authorization = `Basic ${Buffer.from(`${a.user ?? p.secrets.apiUser ?? "api"}:${p.secrets.apiKey ?? ""}`).toString("base64")}`;
  else if (a.type === "header" && a.header) headers[String(a.header).toLowerCase()] = String(renderString(a.value || "{{secret.apiKey}}", vars));
  return { url, method, body, headers, attached, okPath: o.okPath as string | undefined, okValues: o.okValues as string[] | undefined };
}

export async function viaEmailProvider(p: RailProvider, m: EmailMessage, to: string[], dryRun = false): Promise<EmailResult & { request?: unknown }> {
  const r = emailRequest(p, m, to);
  if (dryRun) {
    const secrets = Object.values(p.secrets).filter(Boolean).map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    const mask = (v: unknown) => JSON.parse(JSON.stringify(v ?? null).replace(new RegExp(secrets.join("|") || "$^", "g"), "••••"));
    return { ok: true, provider: p.name, request: { method: r.method, url: r.url, body: mask(r.body) } };
  }
  if (!(m.from ?? p.config.from)) return { ok: false, provider: p.name, error: "no sender address (config.from)" };
  if (!p.config.ops?.send?.path && !p.config.baseUrl) return { ok: false, provider: p.name, error: "not configured" };
  let ok = false, error: string | undefined;
  try {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 15_000);
    const res = await fetchImpl(r.url, { method: r.method, headers: r.headers, body: r.method === "GET" ? undefined : JSON.stringify(r.body), signal: ctl.signal }).finally(() => clearTimeout(t));
    const raw = await res.json().catch(() => ({}));
    const flag = r.okPath ? getPath(raw, r.okPath) : undefined;
    ok = res.ok && (r.okPath ? (r.okValues ?? ["true", "success", "sent", "queued", "accepted"]).map((x) => String(x).toLowerCase()).includes(String(flag).toLowerCase()) : true);
    if (!ok) error = `HTTP ${res.status}${flag != null ? ` (${String(flag).slice(0, 40)})` : ""}`;
  } catch (e) { error = `network: ${String((e as Error).message ?? e).slice(0, 80)}`; }
  return { ok, provider: p.name, error, attached: r.attached };
}

/** True when an email provider is active (the UI shows email options as available). */
export async function emailAvailable() {
  const r = await routeFor("email").catch(() => null);
  return !!r && (r.active !== "env" || (r.backup !== null && r.backup !== "env"));
}

/** Send through the active email provider, then the backup. Email off (no provider) → skipped, nothing sent. */
export async function sendEmail(m: EmailMessage): Promise<EmailResult> {
  const to = cleanRecipients(m.to);
  if (!to.length) return { ok: false, provider: "none", error: "no_address", skipped: true };
  const route = await routeFor("email").catch(() => null);
  const order = [route?.active, route?.autoFailover ? route?.backup : null].filter((p): p is RailProvider => !!p && p !== "env");
  if (!order.length) return { ok: false, provider: "none", error: "email_not_configured", skipped: true };
  let last: EmailResult = { ok: false, provider: "none" };
  for (const p of order) {
    last = { ...(await viaEmailProvider(p, m, to)), providerId: p.id };
    await recordHealth(healthId("email", p as Pick), last.ok, last.error);
    if (last.ok) break;
  }
  await db.collection("email_logs").add({ to: to.map(maskEmail), subject: m.sensitive ? "(sensitive)" : m.subject.slice(0, 200), event_type: m.eventType ?? "NOTICE",
    reference_id: m.referenceId ?? null, provider: last.provider, success: last.ok, error_detail: last.error ?? null, created_at: FieldValue.serverTimestamp(),
    expireAt: Timestamp.fromMillis(Date.now() + 180 * 86_400_000) }).catch(() => undefined);
  return last;
}

/** Email a user by uid (their saved email address), if they have one and email is on. Never throws. */
export async function emailUser(uid: string, subject: string, text: string, eventType: string, referenceId?: string): Promise<EmailResult> {
  const email = String((await db.doc(`users/${uid}`).get().catch(() => null))?.get("email") ?? "");
  return sendEmail({ to: email, subject, text, eventType, referenceId }).catch((e) => ({ ok: false, provider: "none", error: String(e) }));
}
/** Test helper for the back office (by provider id). */
export async function testEmailProvider(id: string, to: string, dryRun: boolean) {
  const p = await getProvider(id);
  if (!p || p.kind !== "email") return { ok: false, provider: "none", error: "not an email provider" };
  const msg = { to, subject: "SeloNaChipa test email", text: `This is a test email from SeloNaChipa (${p.name}).\n\nIf you received it, the email provider works.`, eventType: "ADMIN_TEST" };
  return viaEmailProvider(p, msg, cleanRecipients(to), dryRun);
}
