/**
 * SMSala messages: sending, delivery callbacks and missed-callback checks.
 *   smsMessages/{ref}  one row per recipient, written before the request so an early callback finds it. {ref} is random and
 *                      is the only thing SMSala gets to identify the message: never a code, name or number.
 * States: sending → accepted | rejected | unconfirmed → delivered | failed. "delivered" is final.
 */
import { randomBytes, createHash, timingSafeEqual } from "node:crypto";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { logger } from "firebase-functions/v2";
import { PUBLIC_BASE, db } from "../config";
import { SENSITIVE_EVENTS, redactBody } from "../beem/sms-templates";
import { getProviderAnyStatus, type RailProvider } from "../rails/store";
import type { RailSms, RailSmsResult } from "../rails/sms";
import { SMSALA_BASE_URL, smsalaDetails, smsalaSend, type SmsalaAccount, type SmsalaItem, type SmsalaOutcome } from "./client";
import { MAX_SMS_LENGTH, gsmLength, gsmParts, messageTypeFor, networkOf, nonGsm, plainText, smsalaDlr, zambianMsisdn, type DlrState, type MessageType } from "./text";

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
export const messageRef = (ref: string) => db.doc(`smsMessages/${ref}`);
export const newRef = () => `sm${randomBytes(12).toString("hex")}`;
const REF = /^sm[0-9a-f]{24}$/;

export const accountOf = (p: RailProvider): SmsalaAccount => ({ baseUrl: String(p.config.baseUrl || SMSALA_BASE_URL), token: p.secrets.apiToken ?? "" });
/** The sender ID for a message type. */
export const senderFor = (config: Record<string, any>, type: MessageType): string =>
  String((type === "1" ? config.promotionalSender : type === "3" ? config.otpSender : config.transactionalSender) ?? "").trim();
export const callbackUrl = (p: RailProvider) => p.secrets.callbackSecret ? `${PUBLIC_BASE}/api/sms/smsala/dlr/${p.secrets.callbackSecret}` : null;

/** Checks a message before any SMS is spent. */
export function prepare(p: RailProvider, to: string, text: string, type: MessageType): { to: string; text: string; sender: string } | { error: string } {
  const n = zambianMsisdn(to);
  if (!n) return { error: "invalid_number" };
  const t = plainText(text).trim();
  if (!t) return { error: "empty_message" };
  const odd = nonGsm(t);
  if (odd.length) return { error: `SMSala can't send these characters yet: ${odd.slice(0, 5).join(" ")}` };
  if (gsmLength(t) > MAX_SMS_LENGTH) return { error: `The message is too long (${gsmLength(t)} of ${MAX_SMS_LENGTH} characters)` };
  const sender = senderFor(p.config, type);
  if (!sender) return { error: "The SMSala sender ID for this message type is not set" };
  return { to: n, text: t, sender };
}

export interface BatchItem { ref: string; to: string; text: string; type: MessageType; eventType: string; referenceId?: string | null; sensitive?: boolean; campaignId?: string | null }
/** Sends up to one request's worth of messages and records each. Never throws; an unexpected problem is "unconfirmed". */
export async function sendBatch(p: RailProvider, items: BatchItem[]): Promise<Map<string, SmsalaOutcome>> {
  const out = new Map<string, SmsalaOutcome>(), ready: SmsalaItem[] = [];
  for (const i of items) {
    const c = prepare(p, i.to, i.text, i.type);
    if ("error" in c) out.set(i.ref, { state: "rejected", error: c.error });
    else ready.push({ ref: i.ref, to: c.to, text: c.text, sender: c.sender, type: i.type, callbackUrl: callbackUrl(p) });
  }
  const meta = new Map(items.map((i) => [i.ref, i])), now = Date.now();
  if (ready.length) {
    const w = db.batch();
    for (const r of ready) {
      const m = meta.get(r.ref)!;
      w.set(messageRef(r.ref), { providerId: p.id, gateway: "smsala", msisdn: r.to, network: networkOf(r.to), type: r.type, eventType: m.eventType, referenceId: m.referenceId ?? null,
        campaignId: m.campaignId ?? null, parts: gsmParts(r.text), state: "sending", messageId: null, atMs: now, nextCheckAt: null, checks: 0, expireAt: Timestamp.fromMillis(now + 90 * DAY) });
    }
    // A code must still go out if this record can't be written; only its delivery report is lost.
    await w.commit().catch((e) => logger.warn("smsala record failed", String(e)));
    const sent = await smsalaSend(accountOf(p), ready).catch(() => new Map<string, SmsalaOutcome>());
    for (const r of ready) out.set(r.ref, sent.get(r.ref) ?? { state: "unconfirmed", error: "SMSala: unexpected problem" });
    await Promise.all(ready.map((r) => recordOutcome(r.ref, out.get(r.ref)!).catch((e) => logger.warn("smsala outcome not saved", String(e)))));
  }
  await Promise.all(items.map((i) => { const o = out.get(i.ref)!;
    return db.collection("sms_logs").add({ msisdn: zambianMsisdn(i.to) ?? String(i.to).replace(/\D/g, "").slice(0, 20), event_type: i.eventType, reference_id: i.referenceId ?? null, application: "selonachipa", provider: p.name,
      message_body: i.sensitive || SENSITIVE_EVENTS.has(i.eventType) || i.type === "3" ? redactBody(i.text) : i.text, beem_code: null, beem_message: o.state === "accepted" ? `Accepted by SMSala${o.messageId ? ` (${o.messageId})` : ""}` : null,
      success: o.state === "accepted", error_detail: o.state === "accepted" ? null : `${o.state}: ${o.error ?? ""}`, created_at: FieldValue.serverTimestamp() }).catch(() => undefined); }));
  return out;
}

/** Saves what SMSala answered, unless a callback already reported the final result. */
async function recordOutcome(ref: string, o: SmsalaOutcome) {
  await db.runTransaction(async (tx) => {
    const d = await tx.get(messageRef(ref));
    if (!d.exists) return;
    const final = ["delivered", "failed"].includes(d.get("state"));
    tx.update(d.ref, { ...(final ? {} : { state: o.state, nextCheckAt: o.state === "accepted" && o.messageId ? Date.now() + 3 * MIN : null }),
      ...(o.messageId ? { messageId: o.messageId } : {}), error: o.error ?? null });
  });
}

/** One message through SMSala (used by the SMS rail). */
export async function viaSmsala(p: RailProvider, m: RailSms, type: MessageType = messageTypeFor(m.eventType)): Promise<RailSmsResult> {
  const ref = newRef();
  const o = (await sendBatch(p, [{ ref, to: m.to, text: m.text, type, eventType: m.eventType ?? "NOTICE", referenceId: m.referenceId, sensitive: m.sensitive }])).get(ref)!;
  return { ok: o.state === "accepted", provider: p.name, error: o.error, requestId: o.messageId, messageRef: ref, unconfirmed: o.state === "unconfirmed" };
}

/** Moves a message forward. Delivered is final; repeats and late updates change nothing. */
export async function applyDelivery(ref: string, state: DlrState, extra: { messageId?: string; raw?: string; cost?: string | null } = {}): Promise<boolean> {
  if (state === "pending") return false;
  return db.runTransaction(async (tx) => {
    const d = await tx.get(messageRef(ref));
    if (!d.exists || d.get("state") === "delivered" || d.get("state") === state) return false;
    tx.update(d.ref, { state, nextCheckAt: null, dlrStatus: String(extra.raw ?? "").slice(0, 30), [`${state}AtMs`]: Date.now(), ...(extra.messageId ? { messageId: extra.messageId } : {}), ...(extra.cost ? { cost: extra.cost } : {}) });
    return true;
  });
}

/** Asks SMSala about one message and saves the answer. The number must match ours. */
async function confirm(p: RailProvider, ref: string, msisdn: string, messageId: string): Promise<{ known: boolean; state: DlrState; raw: string }> {
  const r = await smsalaDetails(accountOf(p), messageId);
  if (!r.found || r.destination !== msisdn) return { known: false, state: "pending", raw: "" };
  const state = smsalaDlr(r.status), raw = String(r.status ?? "");
  await applyDelivery(ref, state, { messageId, raw, cost: r.costText });
  return { known: true, state, raw };
}

/** Delivery of one message now: the saved result, else SMSala is asked. null = nothing to go on. */
export async function smsalaDeliveryState(ref: string): Promise<{ state: DlrState; raw: string } | null> {
  const d = (await messageRef(ref).get()).data();
  if (!d) return null;
  if (d.state === "delivered" || d.state === "failed") return { state: d.state, raw: d.dlrStatus ?? "" };
  const p = d.messageId ? await getProviderAnyStatus(d.providerId) : null;
  if (!p) return null;
  const r = await confirm(p, ref, d.msisdn, d.messageId);
  return r.known ? { state: r.state, raw: r.raw } : null;
}

const same = (a: string, b: string) => { const h = (x: string) => createHash("sha256").update(x).digest(); return timingSafeEqual(h(a), h(b)); };
let ids: { at: number; list: string[] } | null = null;
export const clearSmsalaCache = () => { ids = null; };
async function smsalaProviders(): Promise<RailProvider[]> {
  if (!ids || Date.now() - ids.at > 30_000) ids = { at: Date.now(), list: (await db.collection("railProviders").where("type", "==", "smsala").get()).docs.map((d) => d.id) };
  return (await Promise.all(ids.list.map((id) => getProviderAnyStatus(id)))).filter((p): p is RailProvider => !!p);
}

/**
 * Delivery callback (POST /api/sms/smsala/dlr/{secret}). Callbacks are unsigned, so the body only tells us which message to
 * ask SMSala about; the saved status always comes from Dlr/GetDetails. Returns the HTTP status to answer with.
 */
export async function smsalaCallback(secret: string, body: any): Promise<number> {
  let p: RailProvider | null = null;
  for (const x of await smsalaProviders()) if (same(secret, x.secrets.callbackSecret || randomBytes(16).toString("hex"))) p = x;
  if (!p) return 403;
  if (!body || typeof body !== "object" || Array.isArray(body)) return 400;
  const ref = String(body.userReferenceId ?? ""), to = zambianMsisdn(body.destinationAddress);
  const given = body.messageId == null ? "" : String(body.messageId);
  if (!REF.test(ref) || !to || !/^[\w-]{0,60}$/.test(given)) return 400;
  const d = (await messageRef(ref).get()).data();
  if (!d) return 404;
  if (d.providerId !== p.id || d.msisdn !== to || (d.messageId && given && d.messageId !== given)) { logger.warn("smsala callback doesn't match its message", { ref }); return 409; }
  if (d.state === "delivered") return 200;
  const messageId = d.messageId || given;
  if (!messageId) return 400;
  const r = await confirm(p, ref, d.msisdn, messageId);
  // Not confirmed yet: the regular check asks again shortly. An ID that only the callback gave us is not trusted until confirmed.
  if ((!r.known || r.state === "pending") && d.messageId) await messageRef(ref).update({ nextCheckAt: Date.now() + MIN }).catch(() => undefined);
  return 200;
}

/** Missed callbacks: asks SMSala about messages still pending, a small batch at a time, and gives up after 24 hours. */
export async function checkPendingMessages(limit = 40, now = Date.now()): Promise<{ checked: number; settled: number }> {
  const due = (await db.collection("smsMessages").where("nextCheckAt", "<=", now).orderBy("nextCheckAt").limit(limit).get()).docs;
  let settled = 0;
  for (let k = 0; k < due.length; k += 5) await Promise.all(due.slice(k, k + 5).map(async (d) => {
    const x = d.data();
    if (now - x.atMs > DAY) { await d.ref.update({ nextCheckAt: null, gaveUp: true }); return; }
    const p = await getProviderAnyStatus(x.providerId);
    const r = p && x.messageId ? await confirm(p, d.id, x.msisdn, x.messageId) : { known: false, state: "pending" as const };
    if (r.known && r.state !== "pending") { settled++; return; }
    const checks = (x.checks ?? 0) + 1;
    // A callback may have settled it meanwhile: only messages still being checked are rescheduled.
    await db.runTransaction(async (tx) => { const c = await tx.get(d.ref); if (c.get("nextCheckAt") != null) tx.update(d.ref, { checks, nextCheckAt: now + Math.min(HOUR, 3 * MIN * 2 ** checks) }); });
  }).map((x) => x.catch((e) => logger.warn("smsala check failed", String(e)))));
  return { checked: due.length, settled };
}
