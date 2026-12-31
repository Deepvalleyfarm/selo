/** Back office rules for an SMSala account: what may be saved, and what must be true before it carries production SMS. */
import { randomBytes } from "node:crypto";
import { HttpsError } from "firebase-functions/v2/https";
import { db } from "../config";
import type { RailProvider } from "../rails/store";
import { SMSALA_BASE_URL, smsalaSenders, type ApprovedSender } from "./client";
import { accountOf, prepare, senderFor } from "./messages";
import { NETWORKS, TYPE_LABEL, type MessageType } from "./text";

const DAY = 86_400_000;
const TYPES: MessageType[] = ["1", "2", "3"];
const SENDER_NAME: Record<MessageType, string> = { "1": "promotional", "2": "transactional", "3": "OTP" };

export function cleanSmsalaConfig(c: Record<string, any>): Record<string, any> {
  const sender = (v: unknown, label: string) => { const s = String(v ?? "").trim(); if (s && !/^(?:[A-Za-z0-9 ._&-]{3,11}|\d{3,15})$/.test(s)) throw new HttpsError("invalid-argument", `The ${label} sender ID must be 3 to 11 letters and numbers.`); return s; };
  const num = (v: unknown, d: number, min: number, max: number, label: string) => { const n = v === undefined || v === null || v === "" ? d : Number(v); if (!(n >= min && n <= max)) throw new HttpsError("invalid-argument", `${label} must be from ${min} to ${max}.`); return n; };
  const baseUrl = String(c.baseUrl ?? "").trim() || SMSALA_BASE_URL;
  // The token goes to this address, so it can only be SMSala's.
  let host = ""; try { const u = new URL(baseUrl); if (u.protocol === "https:" && !u.username && !u.port) host = u.hostname; } catch { /* refused below */ }
  if (!/(^|\.)smsala\.com$/.test(host)) throw new HttpsError("invalid-argument", "The address must be an https address on smsala.com.");
  return { baseUrl: baseUrl.replace(/\/+$/, ""), promotionalSender: sender(c.promotionalSender, "promotional"), transactionalSender: sender(c.transactionalSender, "transactional"), otpSender: sender(c.otpSender, "OTP"),
    batchSize: Math.floor(num(c.batchSize, 50, 1, 100, "Batch size")), ratePerSecond: num(c.ratePerSecond, 2, 0.1, 20, "Requests per second") };
}
export const newCallbackSecret = () => randomBytes(24).toString("hex");

const approvedFor = (list: ApprovedSender[], sender: string, type: MessageType) =>
  list.some((s) => s.senderId.toLowerCase() === sender.toLowerCase() && /zambia/i.test(s.country) && s.type === type && /^approved$/i.test(s.status.trim()));

export interface SenderCheck { type: string; sender: string; approved: boolean }
export async function checkSenders(p: RailProvider): Promise<{ ok: boolean; error?: string; checks: SenderCheck[]; approved: ApprovedSender[] }> {
  const r = await smsalaSenders(accountOf(p));
  if (!r.ok) return { ok: false, error: r.error, checks: [], approved: [] };
  const checks = TYPES.map((t) => { const sender = senderFor(p.config, t); return { type: TYPE_LABEL[t], sender, approved: !!sender && approvedFor(r.senders, sender, t) }; });
  return { ok: checks.every((c) => c.approved), checks, approved: r.senders.filter((s) => /zambia/i.test(s.country)) };
}

/** Everything still missing before SMSala can be the production gateway, in plain words. Empty = ready. */
export async function missingFor(p: RailProvider, o: { needTest: boolean } = { needTest: true }): Promise<string[]> {
  const out: string[] = [];
  if (!p.secrets.apiToken) return ["The SMSala token isn't saved."];
  for (const t of TYPES) if (!senderFor(p.config, t)) out.push(`The ${SENDER_NAME[t]} sender ID isn't set.`);
  const c = await checkSenders(p);
  if (c.error) out.push(`Approved senders couldn't be checked: ${c.error}.`);
  else for (const [i, x] of c.checks.entries()) if (x.sender && !x.approved) out.push(`Sender "${x.sender}" isn't approved for Zambia for ${SENDER_NAME[TYPES[i]]} SMS.`);
  if (o.needTest) {
    const at = Number((await db.doc(`railProviders/${p.id}`).get()).get("lastTest.acceptedAtMs") ?? 0);
    if (Date.now() - at > DAY) out.push("No test SMS was accepted in the last 24 hours. Send one with Test.");
  }
  return out;
}

/** What a test would send, with the token hidden. */
export function previewSmsala(p: RailProvider, to: string, text: string, type: MessageType) {
  const c = prepare(p, to, text, type);
  return "error" in c ? { problem: c.error } : { method: "POST", url: `${p.config.baseUrl || SMSALA_BASE_URL}/SendSmsV2`, body: { apiToken: "••••", messageType: type, messageEncoding: "1", destinationAddress: c.to, sourceAddress: c.sender,
    messageText: c.text, callBackUrl: p.secrets.callbackSecret ? "(our private delivery report address)" : "(none)", userReferenceId: "(a new random reference)" } };
}

/** Code results per gateway and network over the last 7 days. */
export async function codeResults(now = Date.now()) {
  const from = new Date(now - 6 * DAY).toISOString().slice(0, 10);
  const docs = (await db.collection("smsCodeStats").where("day", ">=", from).get()).docs;
  const sum = new Map<string, { gateway: string; network: string; sent: number; delivered: number; failed: number; entered: number }>();
  for (const d of docs) for (const [gateway, nets] of Object.entries((d.get("gateways") ?? {}) as Record<string, any>)) for (const network of NETWORKS) {
    const v = nets?.[network]; if (!v) continue;
    const k = `${gateway}|${network}`, x = sum.get(k) ?? { gateway, network, sent: 0, delivered: 0, failed: 0, entered: 0 };
    for (const f of ["sent", "delivered", "failed", "entered"] as const) x[f] += Number(v[f] ?? 0);
    sum.set(k, x);
  }
  return [...sum.values()].sort((a, b) => a.gateway.localeCompare(b.gateway) || NETWORKS.indexOf(a.network as any) - NETWORKS.indexOf(b.network as any));
}
