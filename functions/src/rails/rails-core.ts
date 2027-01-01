/**
 * Integration rails — pure helpers shared by payment and SMS providers configured from the back office
 * (no code change to switch provider). Unit-tested.
 *
 * A "generic REST" provider is described entirely by data: base URL, auth, request templates with {{placeholders}},
 * where to read the answer (JSON paths), how to map provider statuses to ours, and how to read and verify webhooks.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export type Vars = Record<string, string | number | boolean | null | undefined>;

/** Value at a JSON path: "data.transaction.status", "items[0].id", "$.result" (leading $ optional). */
export function getPath(obj: unknown, path: string | null | undefined): unknown {
  if (!path) return undefined;
  const parts = path.replace(/^\$\.?/, "").split(/\.|\[(\d+)\]/).filter((p) => p !== undefined && p !== "");
  let cur: any = obj;
  for (const p of parts) { if (cur == null) return undefined; cur = cur[/^\d+$/.test(p) && Array.isArray(cur) ? Number(p) : p]; }
  return cur;
}

/** "{{amountKwacha}}" → value. A string that is exactly one placeholder keeps the value's type (numbers stay numbers). */
export function renderString(tpl: string, vars: Vars): unknown {
  const only = /^\{\{\s*([\w.]+)\s*\}\}$/.exec(tpl);
  if (only) return vars[only[1]] ?? "";
  return tpl.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, k) => String(vars[k] ?? ""));
}

/** Render a JSON body template (object, or JSON text) by replacing placeholders in every string value. */
export function renderBody(tpl: unknown, vars: Vars): unknown {
  const t = typeof tpl === "string" ? (() => { try { return JSON.parse(tpl); } catch { return tpl; } })() : tpl;
  const walk = (v: unknown): unknown => typeof v === "string" ? renderString(v, vars) : Array.isArray(v) ? v.map(walk)
    : v && typeof v === "object" ? Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, walk(x)])) : v;
  return walk(t);
}

/** Phone number in the format a provider expects. */
/**
 * A number in the provider's format. callingCode is the recipient country's (Zambia's 260 by default); the format names
 * keep their Zambian labels: "+260" means international with a plus, the default international without one.
 */
export function formatMsisdn(msisdn: string, format: string | undefined, callingCode = "260"): string {
  const d = String(msisdn).replace(/\D/g, ""), cc = callingCode.replace(/\D/g, "") || "260";
  const local = d.startsWith(cc) ? d.slice(cc.length) : d.replace(/^0/, "");
  switch (format) { case "0": return `0${local}`; case "+260": return `+${cc}${local}`; case "local": return local; default: return `${cc}${local}`; }
}

export type Normalised = "Successful" | "Failed" | "Pending";
/** Provider status → ours, using the provider's success / failure lists (case-insensitive). Unknown = Pending (never assumed paid). */
export function mapStatus(raw: unknown, map: { success?: string[]; failed?: string[] } | undefined): Normalised {
  const s = String(raw ?? "").trim().toLowerCase();
  if (!s) return "Pending";
  if ((map?.success ?? ["successful", "success", "completed", "paid", "approved"]).some((x) => x.toLowerCase() === s)) return "Successful";
  if ((map?.failed ?? ["failed", "failure", "declined", "rejected", "cancelled", "canceled", "expired", "error"]).some((x) => x.toLowerCase() === s)) return "Failed";
  return "Pending";
}

/** Webhook signature check. Types: none · hmac_sha256_hex · hmac_sha256_base64 (over the raw body) · standard (id.timestamp.body). */
export function verifySignature(type: string | undefined, secret: string | null | undefined, rawBody: Buffer | string, headers: Record<string, unknown>,
  header?: string | null, toleranceS = 300, nowS = Math.floor(Date.now() / 1000)): boolean {
  if (!type || type === "none") return true;
  if (!secret) return false;
  const h = (k: string) => { const v = headers[k.toLowerCase()] ?? headers[k]; return Array.isArray(v) ? String(v[0]) : v == null ? "" : String(v); };
  const body = typeof rawBody === "string" ? rawBody : rawBody.toString("utf8");
  const eq = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };
  if (type === "standard") {
    const id = h("webhook-id"), ts = h("webhook-timestamp"), sigs = h("webhook-signature");
    if (!id || !ts || !sigs || Math.abs(nowS - Number(ts)) > toleranceS) return false;
    const key = secret.startsWith("whsec_") ? Buffer.from(secret.slice(6), "base64") : Buffer.from(secret);
    const want = createHmac("sha256", key).update(`${id}.${ts}.${body}`).digest("base64");
    return sigs.split(" ").some((s) => eq(s.replace(/^v1,/, ""), want));
  }
  const got = h(header || "x-signature").replace(/^sha256=/, "");
  if (!got) return false;
  const mac = createHmac("sha256", secret).update(body);
  return eq(got, type === "hmac_sha256_base64" ? mac.digest("base64") : mac.digest("hex"));
}

/** Read a webhook into our event shape using the provider's paths. */
export function readWebhook(body: unknown, m: { referencePath?: string; statusPath?: string; messagePath?: string; identifierPath?: string; amountPath?: string; typePath?: string } | undefined,
  statusMap?: { success?: string[]; failed?: string[] }) {
  const ref = String(getPath(body, m?.referencePath ?? "referenceId") ?? getPath(body, "data.referenceId") ?? "");
  const rawStatus = getPath(body, m?.statusPath ?? "status") ?? getPath(body, "data.status");
  const amount = Number(getPath(body, m?.amountPath ?? "amount") ?? 0) || 0;
  return { referenceId: ref.slice(0, 120), status: mapStatus(rawStatus, statusMap), providerStatus: String(rawStatus ?? "").slice(0, 60),
    message: String(getPath(body, m?.messagePath ?? "message") ?? "").slice(0, 300), identifier: String(getPath(body, m?.identifierPath ?? "identifier") ?? "").slice(0, 120),
    amount, type: String(getPath(body, m?.typePath ?? "type") ?? "").slice(0, 40) };
}

/** Keep a provider's base URL to public https hosts (no internal addresses). */
export function urlProblem(u: string | undefined): string | null {
  if (!u) return "Enter the API base URL.";
  let x: URL; try { x = new URL(u); } catch { return "The base URL isn't valid."; }
  if (x.protocol !== "https:") return "The base URL must start with https://";
  if (/^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.|\[?::1\]?$)/i.test(x.hostname) || /^172\.(1[6-9]|2\d|3[01])\./.test(x.hostname) || x.hostname.endsWith(".internal"))
    return "Internal addresses aren't allowed.";
  return null;
}

/** Mask a secret for display: "sk_live_…a1b2". */
export const maskSecret = (s: string | null | undefined) => !s ? "" : s.length <= 6 ? "••••" : `${s.slice(0, 4)}…${s.slice(-4)}`;

/** Mask to the last 4 characters only ("…a1b2"). */
export const maskLast4 = (s: string | null | undefined) => !s ? "" : s.length <= 8 ? "••••" : `…${s.slice(-4)}`;

/**
 * True only when the connection was never made, so nothing can have been sent. A timeout or a dropped connection
 * returns false: the message may already have gone.
 */
export function neverSent(e: unknown): boolean {
  const codes = [(e as any)?.code, (e as any)?.cause?.code, ...((e as any)?.cause?.errors ?? []).map((x: any) => x?.code)];
  return codes.some((c) => ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "UND_ERR_CONNECT_TIMEOUT"].includes(String(c)));
}
