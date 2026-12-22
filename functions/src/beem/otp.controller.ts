/**
 * BEEM-OTP-001 · OTP routes.
 *  - Callables used by the Android app: auth_sendOtp / auth_verifyOtp.
 *  - HTTP (web and other apps): POST /api/auth/otp/request, POST /api/auth/otp/verify (Hosting rewrite /api/** → api).
 * SeloNaChipa glue: "signup" refuses numbers that already have an account, and a verified number receives a one-time
 * otpToken that auth_register consumes (so registration can't skip verification).
 */
import { createHash, randomBytes } from "node:crypto";
import { Timestamp } from "firebase-admin/firestore";
import { HttpsError, type CallableRequest } from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { onCall } from "../activity";
import { db } from "../config";
import { BEEM_SECRETS, beemConfig, cleanMsisdn } from "./beem.config";
import type { Meta, RequestResult, VerifyResult } from "./beem-otp.service";
import { otpService } from "./index";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const CONTEXTS = new Set(["signup", "phone_change", "pin_reset", "checkout"]);

export function metaOf(req: { ip?: string; headers?: Record<string, unknown>; get?: (h: string) => string | undefined }, uid?: string | null): Meta {
  const fwd = String(req.headers?.["x-forwarded-for"] ?? "").split(",")[0].trim();
  return { ip: fwd || req.ip || null, userAgent: (req.get?.("user-agent") ?? String(req.headers?.["user-agent"] ?? "")) || null, uid: uid ?? null };
}

/** Request flow with SeloNaChipa's account checks in front of the shared service. */
export async function requestOtp(msisdnRaw: unknown, appContext: unknown, meta: Meta): Promise<RequestResult> {
  const ctx = CONTEXTS.has(String(appContext)) ? String(appContext) : "signup";
  const m = cleanMsisdn(msisdnRaw, beemConfig().countryCodes);
  // Check before sending, so no SMS is spent on a number that can't sign up. A light buyer profile (web checkout
  // with Selo Escrow, no PIN yet) can sign up: the app account takes it over and keeps its orders.
  const idx = m && (ctx === "signup" || ctx === "checkout") ? await db.doc(`msisdnIndex/+${m}`).get() : null;
  if (ctx === "signup" && idx?.exists && idx.get("lite") !== true)
    return { success: false, reason: "exists", message: "This number already has an account. Log in instead." };
  // Web checkout: a full account logs in with its PIN instead of an SMS code.
  if (ctx === "checkout" && idx?.exists && idx.get("lite") !== true)
    return { success: false, reason: "has_account", message: "This number has a SeloNaChipa account. Enter your PIN to continue." } as RequestResult;
  // Outside Zambia: no code is sent until SeloNaChipa operates in that country and sign-up there is open.
  if (m && (ctx === "signup" || ctx === "checkout") && !m.startsWith("260")) {
    const gate = await (await import("../country/signup")).signupCountryFor(`+${m}`).then(() => null).catch((e: any) => String(e?.message ?? "Sign-up isn't open in this country yet."));
    if (gate) return { success: false, reason: "country_not_open", message: gate } as RequestResult;
  }
  return otpService.request(msisdnRaw, ctx, meta);
}

/** A verified number stays verified long enough to finish the longest sign-up (KYC documents, photos). */
export const OTP_TOKEN_HOURS = 24;

/** Verify flow; on success issues the one-time registration token. */
export async function verifyOtp(pinId: unknown, pin: unknown, msisdnRaw: unknown, meta: Meta): Promise<VerifyResult & { otpToken?: string }> {
  const r = await otpService.verify(pinId, pin, msisdnRaw, meta);
  if (!r.success) return r;
  const token = randomBytes(16).toString("hex");
  await db.doc(`otp/+${r.msisdn}`).set({ verified: true, tokenHash: sha(token), tokenExpiresAt: Timestamp.fromMillis(Date.now() + OTP_TOKEN_HOURS * 3_600_000),
    appContext: r.appContext, verifiedAt: Timestamp.now() });
  if (r.appContext === "phone_change" && meta.uid) await db.doc(`users/${meta.uid}`).set({ msisdnVerified: true, msisdnVerifiedAt: Timestamp.now() }, { merge: true });
  return { ...r, otpToken: token };
}

const fail = (r: { reason: string; message: string; beemCode?: number | null; retryAfterSeconds?: number }) => {
  const code = r.reason === "rate_limited" ? "resource-exhausted" : r.reason === "exists" ? "already-exists" : r.reason === "invalid_number" || r.reason === "invalid_input" ? "invalid-argument"
    : r.reason === "config" || r.reason === "auth" || r.reason === "country_not_open" || r.reason === "has_account" ? "failed-precondition" : r.reason === "network" || r.reason === "server" ? "unavailable" : r.reason === "beem_101" ? "aborted" : "permission-denied";
  return new HttpsError(code, r.message, { reason: r.reason, beemCode: r.beemCode ?? null, retryAfterSeconds: r.retryAfterSeconds ?? null });
};

/** Sends a Beem OTP. Returns { pinId, expiresInSeconds } — never the PIN. */
export const auth_sendOtp = onCall({ secrets: BEEM_SECRETS }, async (req: CallableRequest) => {
  const r = await requestOtp(req.data?.msisdn, req.data?.appContext ?? "signup", metaOf(req.rawRequest, req.auth?.uid));
  if (!r.success) throw fail(r);
  return { success: true, pinId: r.pinId, expiresInSeconds: r.expiresInSeconds, expiresInSec: r.expiresInSeconds, resendAfterSeconds: r.resendAfterSeconds, reused: r.reused === true };
});

/** Verifies the PIN (typed or auto-read from the SMS). Body: { msisdn, pinId, pin }. */
export const auth_verifyOtp = onCall({ secrets: BEEM_SECRETS }, async (req: CallableRequest) => {
  const r = await verifyOtp(req.data?.pinId, req.data?.pin ?? req.data?.code, req.data?.msisdn, metaOf(req.rawRequest, req.auth?.uid));
  if (!r.success) throw fail(r);
  return { success: true, otpToken: r.otpToken };
});

/**
 * Every minute: sign-up codes sent by SMS that the network hasn't confirmed delivering get a backup code through
 * Beem OTP (either code is accepted under the pinId the app already holds, so installed apps need no update).
 */
export const otp_deliveryCheck = onSchedule({ schedule: "every 1 minutes", secrets: BEEM_SECRETS, timeoutSeconds: 120 }, async () => {
  const r = await otpService.checkDelivery();
  if (r.checked) console.log("otp delivery check", r);
});
