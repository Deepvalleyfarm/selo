/**
 * SMSala HTTP client (https://api2.smsala.com). POST with JSON only: the GET forms put the token in the URL.
 *
 * Each recipient is one array item with its own userReferenceId, and gets one of three answers:
 *   accepted     SMSala took the message (this is not "delivered")
 *   rejected     SMSala definitely did not take it: another gateway may be tried
 *   unconfirmed  it may already have gone (timeout, dropped connection, unreadable or missing answer): don't send again
 * The token is only ever in the request body. It never appears in an error or a log.
 */
import { redactBody } from "../beem/sms-templates";
import { neverSent } from "../rails/rails-core";
import type { MessageType } from "./text";

export const SMSALA_BASE_URL = "https://api2.smsala.com";
export const SMSALA_TIMEOUT_MS = 15_000;

let fetchImpl: typeof fetch = (...a) => fetch(...a);
/** Test hook. */
export function _setSmsalaTransport(f: typeof fetch) { fetchImpl = f; }

export interface SmsalaAccount { baseUrl: string; token: string }
export interface SmsalaItem { ref: string; to: string; text: string; sender: string; type: MessageType; callbackUrl?: string | null }
export interface SmsalaOutcome { state: "accepted" | "rejected" | "unconfirmed"; messageId?: string; error?: string }

/** What SMSala says back, safe to log and show: no token, no codes or phone numbers, short. */
const clean = (s: unknown, token: string) => redactBody((token ? String(s ?? "").split(token).join("••••") : String(s ?? "")).replace(/\s+/g, " ").trim()).slice(0, 120);

export const sendBody = (a: Pick<SmsalaAccount, "token">, i: SmsalaItem): Record<string, string> => ({
  apiToken: a.token, messageType: i.type, messageEncoding: "1", destinationAddress: i.to, sourceAddress: i.sender, messageText: i.text,
  ...(i.callbackUrl ? { callBackUrl: i.callbackUrl } : {}), userReferenceId: i.ref,
});

type Reply = { status: number; json: unknown; readable: boolean } | { failed: string; notSent: boolean };
async function post(a: SmsalaAccount, path: string, body: unknown): Promise<Reply> {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), SMSALA_TIMEOUT_MS);
  try {
    // A redirect is never followed: it would carry the token to another address.
    const r = await fetchImpl(`${a.baseUrl.replace(/\/+$/, "")}${path}`, { method: "POST", redirect: "manual", signal: ctl.signal,
      headers: { accept: "application/json", "content-type": "application/json" }, body: JSON.stringify(body) });
    const raw = await r.text();
    try { return { status: r.status, json: JSON.parse(raw), readable: true }; } catch { return { status: r.status, json: null, readable: false }; }
  } catch (e) {
    return { failed: ctl.signal.aborted ? "no answer within 15 seconds" : "connection problem", notSent: neverSent(e) };
  } finally { clearTimeout(t); }
}

const digits = (v: unknown) => String(v ?? "").replace(/\D/g, "");

/** Reads one item of SMSala's answer. Accepted needs OperationCode 0 and Status "Success". */
function outcomeOf(x: any, token: string): SmsalaOutcome {
  const op = x?.OperationCode, status = String(x?.Status ?? "").trim().toLowerCase();
  if ((op === undefined || op === null || op === "") && !status) return { state: "unconfirmed", error: "SMSala's answer for this number was incomplete" };
  const messageId = x?.MessageId != null && String(x.MessageId) !== "" && String(x.MessageId) !== "0" ? String(x.MessageId) : undefined;
  if (op !== null && op !== "" && Number(op) === 0 && status === "success") return { state: "accepted", messageId };
  return { state: "rejected", error: `SMSala refused it (code ${clean(op ?? "none", token)}${x?.Remarks ? `: ${clean(x.Remarks, token)}` : ""})` };
}

/** Sends one request (up to the batch size). Every recipient gets an outcome, matched by reference or number, never by position. */
export async function smsalaSend(a: SmsalaAccount, items: SmsalaItem[]): Promise<Map<string, SmsalaOutcome>> {
  const all = (o: SmsalaOutcome) => new Map(items.map((i) => [i.ref, { ...o }]));
  if (!items.length) return new Map();
  if (!a.token) return all({ state: "rejected", error: "The SMSala token is not set" });
  const bodies = items.map((i) => sendBody(a, i));
  const r = await post(a, "/SendSmsV2", bodies.length === 1 ? bodies[0] : bodies);
  if ("failed" in r) return all({ state: r.notSent ? "rejected" : "unconfirmed", error: `SMSala: ${r.failed}` });
  const ok2xx = r.status >= 200 && r.status < 300;
  if (!ok2xx) {
    // 5xx and 408 can come after the message was taken. Other refusals, 429 and 503 mean it wasn't.
    const maybe = r.status === 408 || (r.status >= 500 && r.status !== 503);
    return all({ state: maybe ? "unconfirmed" : "rejected", error: `SMSala answered HTTP ${r.status}` });
  }
  if (!Array.isArray(r.json)) return all({ state: "unconfirmed", error: "SMSala's answer could not be read" });
  const out = new Map<string, SmsalaOutcome>(), byRef = new Map(items.map((i) => [i.ref, i]));
  const noRef: any[] = [];
  for (const x of r.json as any[]) {
    const ref = x?.UserReferenceId;
    if (ref === null || ref === undefined || ref === "") { noRef.push(x); continue; }
    const i = byRef.get(String(ref));
    if (i && !out.has(i.ref)) out.set(i.ref, outcomeOf(x, a.token));
  }
  for (const x of noRef) {
    const open = items.filter((i) => !out.has(i.ref) && i.to === digits(x?.DestinationAddress));
    if (open.length === 1) out.set(open[0].ref, outcomeOf(x, a.token)); // two open messages to one number can't be told apart
  }
  for (const i of items) if (!out.has(i.ref)) out.set(i.ref, { state: "unconfirmed", error: "SMSala's answer didn't include this number" });
  return out;
}

export interface SmsalaDetails { found: boolean; status?: unknown; destination?: string; costText?: string | null; error?: string }
/** Delivery lookup for one message. The inner ErrorCode is 1 on delivered messages, so it is never read as a failure. */
export async function smsalaDetails(a: SmsalaAccount, messageId: string): Promise<SmsalaDetails> {
  const r = await post(a, "/Dlr/GetDetails", { apiToken: a.token, messageId: String(messageId) });
  if ("failed" in r) return { found: false, error: r.failed };
  const j = r.json as any;
  if (r.status < 200 || r.status >= 300 || j?.IsSuccess !== true || !Array.isArray(j?.ReturnData)) return { found: false, error: r.readable ? `HTTP ${r.status}` : "unreadable answer" };
  const row = j.ReturnData.find((x: any) => String(x?.MessageId ?? "") === String(messageId));
  return row ? { found: true, status: row.DlrStatus, destination: digits(row.DestinationAddress), costText: row.CustomerCost != null ? String(row.CustomerCost).slice(0, 20) : null } : { found: false, error: "message not listed" };
}

export interface ApprovedSender { senderId: string; country: string; type: string; typeName: string; status: string }
export async function smsalaSenders(a: SmsalaAccount): Promise<{ ok: true; senders: ApprovedSender[] } | { ok: false; error: string }> {
  if (!a.token) return { ok: false, error: "The SMSala token is not set" };
  const r = await post(a, "/sender/List", { apiToken: a.token });
  if ("failed" in r) return { ok: false, error: `SMSala: ${r.failed}` };
  const j = r.json as any;
  if (r.status < 200 || r.status >= 300 || !Array.isArray(j?.ReturnData)) return { ok: false, error: `SMSala didn't return the sender list (HTTP ${r.status})` };
  return { ok: true, senders: j.ReturnData.slice(0, 500).map((x: any) => ({ senderId: String(x?.SenderId ?? "").slice(0, 40), country: String(x?.CountryName ?? "").slice(0, 60),
    type: String(x?.MessageTypeId ?? ""), typeName: String(x?.MessageTypeName ?? "").slice(0, 40), status: String(x?.StatusName ?? "").slice(0, 40) })) };
}
