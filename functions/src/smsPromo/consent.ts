/**
 * Who may get promotional SMS.
 *   smsMarketing/{260XXXXXXXXX}  { consent: { atMs, source, evidence | wording + wordingVersion, recordedBy, recordedAtMs } | null, consentAtMs, optedOutAtMs, token, recentSends }
 *   smsOptLinks/{token}          { msisdn } — the short link at the end of every promotional SMS
 * No record means no consent. Opting out applies at once and only a newer consent undoes it. Codes and order updates never
 * look at any of this.
 */
import { randomInt } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { PUBLIC_BASE, db } from "../config";
import { zambianMsisdn } from "../smsala/text";

export interface Marketing { consent?: { atMs: number; source: string; evidence?: string; wording?: string; wordingVersion?: string; recordedBy?: string } | null; consentAtMs?: number | null; optedOutAtMs?: number | null; token?: string; recentSends?: number[] }
export const marketingRef = (msisdn: string) => db.doc(`smsMarketing/${msisdn}`);
export const hasConsent = (m: Marketing | undefined) => !!m?.consent?.atMs && !!m.consent.source && !(m.optedOutAtMs && m.optedOutAtMs >= m.consent.atMs);

/** True when this number has opted out of promotional SMS. */
export async function optedOut(to: string): Promise<boolean> {
  const n = zambianMsisdn(to);
  const m = n ? (await marketingRef(n).get()).data() as Marketing | undefined : undefined;
  return !!m?.optedOutAtMs && !hasConsent(m);
}

const LETTERS = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const newToken = () => Array.from({ length: 11 }, () => LETTERS[randomInt(LETTERS.length)]).join("");
const TOKEN = /^[A-Za-z0-9]{11}$/;
const HOST = PUBLIC_BASE.replace(/^https:\/\//, "");
/** The end of every promotional SMS. */
export const optOutText = (token: string) => `\nStop: ${HOST}/o/${token}`;
/** Every opt-out ending has this length, so the message length is known before any link exists. */
export const OPT_OUT_LENGTH = optOutText("x".repeat(11)).length;

/** The number's opt-out link, made once. */
export async function tokenFor(msisdn: string): Promise<string> {
  return db.runTransaction(async (tx) => {
    const have = (await tx.get(marketingRef(msisdn))).get("token");
    if (have) return have as string;
    const token = newToken();
    tx.create(db.doc(`smsOptLinks/${token}`), { msisdn, createdAt: FieldValue.serverTimestamp() });
    tx.set(marketingRef(msisdn), { token }, { merge: true });
    return token;
  });
}

export async function recordConsent(msisdn: string, c: { atMs: number; source: string; evidence: string }, by: string): Promise<"saved" | "older" | "opted_out"> {
  return db.runTransaction(async (tx) => {
    const m = (await tx.get(marketingRef(msisdn))).data() as Marketing | undefined;
    if (m?.consent && m.consent.atMs >= c.atMs) return "older";
    tx.set(marketingRef(msisdn), { consent: { ...c, recordedBy: by, recordedAtMs: Date.now() }, consentAtMs: c.atMs }, { mergeFields: ["consent", "consentAtMs"] });
    return m?.optedOutAtMs && m.optedOutAtMs >= c.atMs ? "opted_out" : "saved";
  });
}
/** Agreed on selonachipa.com/sms with a code sent to the number. Someone who already agreed keeps their first record; an opt-out is undone only by agreeing again after it. */
export async function agreeOnWeb(msisdn: string, w: { version: string; text: string }): Promise<void> {
  await db.runTransaction(async (tx) => {
    const m = (await tx.get(marketingRef(msisdn))).data() as Marketing | undefined;
    if (hasConsent(m)) return;
    const atMs = Math.max(Date.now(), (m?.optedOutAtMs ?? 0) + 1);
    tx.set(marketingRef(msisdn), { consent: { atMs, source: "web_page", wording: w.text, wordingVersion: w.version }, consentAtMs: atMs }, { mergeFields: ["consent", "consentAtMs"] });
  });
}
/** Takes a consent record away. The number then gets no promotional SMS until the person agrees again. */
export async function removeConsent(msisdn: string): Promise<Marketing["consent"]> {
  return db.runTransaction(async (tx) => {
    const m = (await tx.get(marketingRef(msisdn))).data() as Marketing | undefined;
    if (m?.consent) tx.update(marketingRef(msisdn), { consent: null, consentAtMs: null });
    return m?.consent ?? null;
  });
}
export async function optOut(msisdn: string, via: string) {
  await marketingRef(msisdn).set({ optedOutAtMs: Date.now(), optedOutVia: via }, { merge: true });
}

const page = (title: string, body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title>
<style>body{font:18px/1.5 system-ui,sans-serif;margin:0;padding:32px 20px;max-width:32rem;margin-inline:auto;color:#1c1b1a;background:#fff}h1{font-size:1.4rem}button{font:inherit;font-weight:600;padding:14px 20px;border:0;border-radius:8px;background:#1c1b1a;color:#fff;width:100%}</style></head><body><h1>${title}</h1>${body}</body></html>`;
/**
 * The opt-out page (selonachipa.com/o/{token}). Opening it only shows a button, because phones and message scanners open
 * links by themselves; pressing the button opts out at once.
 */
export async function optOutPage(method: string, token: string): Promise<{ status: number; html: string }> {
  const msisdn = TOKEN.test(token) ? (await db.doc(`smsOptLinks/${token}`).get()).get("msisdn") as string | undefined : undefined;
  if (!msisdn) return { status: 404, html: page("This link isn't valid", "<p>Check the link in your message and try again.</p>") };
  const number = `number ending ${msisdn.slice(-3)}`;
  if (method === "POST") {
    await optOut(msisdn, "link");
    return { status: 200, html: page("You won't get promotional SMS", `<p>We've stopped promotional SMS from SeloNaChipa to the ${number}.</p><p>You'll still get codes and updates about your own orders.</p>`) };
  }
  return { status: 200, html: page("Stop promotional SMS?", `<p>This stops promotional SMS from SeloNaChipa to the ${number}. You'll still get codes and updates about your own orders.</p><form method="post"><button type="submit">Stop promotional SMS</button></form>`) };
}
