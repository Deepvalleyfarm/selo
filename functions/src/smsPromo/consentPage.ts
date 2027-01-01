/**
 * The page where anyone can agree to promotional SMS: selonachipa.com/sms (backoffice/public/sms.html), served by the existing
 * `api` function:
 *   GET  /api/sms/consent           { open }
 *   POST /api/sms/consent/request   { msisdn, agree: true, wording }  sends a code (OTP, through the normal routing)
 *   POST /api/sms/consent/verify    { msisdn, pinId, pin }            saves the consent
 * The code has its own sessions and limits, so it can't replace or use up a sign-up code, and a code from anywhere else doesn't
 * work here. It creates no account and no sign-up token. Answers never say whether a number has an account or has already agreed.
 *   config/smsConsentPage   the off switch and limits (closed until a Super Admin opens it)
 *   smsConsentDays/{date}   { codes } sent that day
 *   otpConsentSessions      the codes' sessions, deleted after a day
 */
import { createHash } from "node:crypto";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { PUBLIC_BASE, db } from "../config";
import { BeemOtpService, type RequestResult } from "../beem/beem-otp.service";
import { firestoreStore, type BeemStore } from "../beem/beem.store";
import { zambianMsisdn } from "../smsala/text";
import { agreeOnWeb, hasConsent, marketingRef, type Marketing } from "./consent";

/** The exact words beside the box, by version. Changing the words on the page needs a new version here; never edit an old one. */
export const WORDINGS: Record<string, string> = { "1": "Send me offers and news from SeloNaChipa by SMS. You can stop at any time." };
export const CURRENT_WORDING = "1";
export const consentCodeText = (code: string) => `SeloNaChipa: ${code} is your code to agree to get offers and news by SMS. It expires in 10 minutes. If you didn't ask for this, ignore it.`;

export interface PageSettings { open: boolean; perNumberPerDay: number; perNumberPerMonth: number; perAddressPerDay: number; perDay: number }
export const PAGE_DEFAULTS: PageSettings = { open: false, perNumberPerDay: 3, perNumberPerMonth: 6, perAddressPerDay: 30, perDay: 500 };
export const pageRef = () => db.doc("config/smsConsentPage");
export async function pageSettings(): Promise<PageSettings> {
  const d = (await pageRef().get()).data() ?? {};
  return Object.fromEntries(Object.entries(PAGE_DEFAULTS).map(([k, v]) => [k, typeof d[k] === typeof v ? d[k] : v])) as unknown as PageSettings;
}
export function cleanPageSettings(d: any): PageSettings {
  const whole = (v: unknown, max: number, label: string) => { const n = Number(v); if (v === null || v === undefined || v === "" || !Number.isInteger(n) || n < 1 || n > max) throw new HttpsError("invalid-argument", `${label} must be a whole number from 1 to ${max}.`); return n; };
  return { open: d?.open === true, perNumberPerDay: whole(d?.perNumberPerDay, 10, "Codes per number per day"), perNumberPerMonth: whole(d?.perNumberPerMonth, 30, "Codes per number in 30 days"),
    perAddressPerDay: whole(d?.perAddressPerDay, 50, "Codes per internet address per day"), perDay: whole(d?.perDay, 100_000, "Codes per day in total") };
}

const DAY = 86_400_000;
const base = firestoreStore(db, { sessions: "otpConsentSessions", rate: "consent_" });
/** The address is only used (hashed) for the limits, and is left out of the code log. */
const store: BeemStore = { ...base, logOtp: (e) => base.logOtp({ ...e, ip_address: null, user_agent: null }) };
// By SMS only: Beem's own code service words its message itself, so it couldn't say what the code is for.
export const consentOtp = new BeemOtpService(store, undefined, undefined, { role: async () => ({ active: false, allowed: false }), text: consentCodeText });
const PURPOSE = "sms_consent/";

const dayRef = () => db.doc(`smsConsentDays/${new Date(Date.now() + 2 * 3_600_000).toISOString().slice(0, 10)}`);
async function takeFromDay(limit: number): Promise<boolean> {
  return db.runTransaction(async (tx) => {
    const n = Number((await tx.get(dayRef())).get("codes") ?? 0);
    if (n >= limit) return false;
    tx.set(dayRef(), { codes: n + 1, expireAt: Timestamp.fromMillis(Date.now() + 90 * DAY) }, { merge: true });
    return true;
  });
}

type Answer = { status: number; body: Record<string, unknown> };
const no = (status: number, reason: string, message: string): Answer => ({ status, body: { success: false, reason, message } });

export async function requestConsentCode(b: any, ip: string | null): Promise<Answer> {
  const s = await pageSettings();
  if (!s.open) return no(503, "closed", "You can't sign up for offers here at the moment. Please try again later.");
  if (b?.agree !== true) return no(400, "not_agreed", "Tick the box to agree first.");
  if (String(b?.wording) !== CURRENT_WORDING) return no(409, "page_changed", "This page has changed. Refresh it and try again.");
  const msisdn = zambianMsisdn(b?.msisdn);
  if (!msisdn) return no(400, "invalid_number", "Enter an Airtel, MTN or Zamtel mobile number, for example 0977 123 456.");
  const address = createHash("sha256").update(ip ?? "unknown").digest("hex").slice(0, 32);
  const taken: string[] = [];
  const undo = () => Promise.all(taken.map((k) => store.unhit(k))).catch(() => undefined);
  for (const [key, days, max] of [[`d:${msisdn}`, 1, s.perNumberPerDay], [`m:${msisdn}`, 30, s.perNumberPerMonth], [`a:${address}`, 1, s.perAddressPerDay]] as const) {
    const n = await store.hit(key, days * DAY); taken.push(key);
    if (n > max) { await undo(); return no(429, "rate_limited", "Too many codes requested. Please try again another day."); }
  }
  const day = dayRef();
  if (!(await takeFromDay(s.perDay))) { await undo(); return no(429, "day_full", "We can't send more codes today. Please try again tomorrow."); }
  let r: RequestResult | null = null;
  try { r = await consentOtp.request(msisdn, `${PURPOSE}${CURRENT_WORDING}`, { ip: address }); }
  finally {
    // Only an SMS that was really sent uses up the limits.
    if (!r?.success || r.reused) await Promise.all([undo(), day.update({ codes: FieldValue.increment(-1) }).catch(() => undefined)]);
  }
  if (!r.success) return no(r.reason === "rate_limited" ? 429 : 503, r.reason, r.message);
  return { status: 200, body: { success: true, pinId: r.pinId, expiresInSeconds: r.expiresInSeconds, resendAfterSeconds: r.resendAfterSeconds } };
}

export async function confirmConsent(b: any): Promise<Answer> {
  const msisdn = zambianMsisdn(b?.msisdn), done: Answer = { status: 200, body: { success: true } };
  if (!msisdn) return no(400, "invalid_number", "Start again and enter your number.");
  if (!(await pageSettings()).open) return no(503, "closed", "You can't sign up for offers here at the moment. Please try again later.");
  const r = await consentOtp.verify(b?.pinId, b?.pin, msisdn);
  if (!r.success) {
    // The right code was already accepted but the answer got lost on the way: say so, and save nothing new.
    if (r.reason === "beem_118" && hasConsent((await marketingRef(msisdn).get()).data() as Marketing | undefined)) return done;
    return no(400, r.reason, r.message);
  }
  const version = r.appContext.startsWith(PURPOSE) ? r.appContext.slice(PURPOSE.length) : "";
  if (!WORDINGS[version]) return no(400, "page_changed", "This page has changed. Refresh it and try again.");
  await agreeOnWeb(msisdn, { version, text: WORDINGS[version] });
  return done;
}

const SITES = [PUBLIC_BASE, PUBLIC_BASE.replace("https://", "https://www.")];
/** Another website can't use its visitors' browsers to send codes. */
const foreign = (origin: string | undefined) => !!origin && !SITES.includes(origin);
export async function consentApi(method: string, step: string, body: any, o: { ip: string | null; origin?: string }): Promise<Answer> {
  if (!step) return method === "GET" ? { status: 200, body: { open: (await pageSettings()).open } } : no(405, "method", "Not allowed.");
  if (method !== "POST") return no(405, "method", "Not allowed.");
  if (foreign(o.origin)) return no(403, "origin", "Open selonachipa.com/sms to do this.");
  return step === "request" ? requestConsentCode(body, o.ip) : confirmConsent(body);
}
