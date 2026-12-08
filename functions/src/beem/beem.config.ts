/**
 * BEEM-OTP-001 · centralised Beem Africa configuration.
 *
 * The same module serves SeloNaChipa and Mabala: only these values change per application.
 * Secrets (API key, secret key) come from Google Secret Manager in Firebase:
 *   firebase functions:secrets:set BEEM_API_KEY
 *   firebase functions:secrets:set BEEM_SECRET_KEY
 * Non-secret values come from functions/.env.<projectId> (see functions/.env.example). Outside Firebase the module
 * reads the same names from process.env.
 * Credentials are never sent to an app or written to a log.
 */
import { defineSecret, defineString } from "firebase-functions/params";
import { parseInternationalMobile } from "../phone";

export const BEEM_API_KEY = defineSecret("BEEM_API_KEY");
export const BEEM_SECRET_KEY = defineSecret("BEEM_SECRET_KEY");
const P = {
  appId: defineString("BEEM_APP_ID", { default: "" }),
  senderId: defineString("BEEM_SENDER_ID", { default: "" }),
  appName: defineString("BEEM_APP_NAME", { default: "Selonachipa" }),
  otpBaseUrl: defineString("BEEM_OTP_BASE_URL", { default: "https://apiotp.beem.africa/v1" }),
  smsBaseUrl: defineString("BEEM_SMS_BASE_URL", { default: "https://apisms.beem.africa/v1" }),
  balanceUrl: defineString("BEEM_BALANCE_URL", { default: "https://apisms.beem.africa/public/v1/vendors/balance" }),
  // Delivery reports: a sign-up code the network didn't deliver is followed by a backup code through Beem OTP.
  // Other sender IDs on the Beem account, tried (same code) when the network doesn't deliver from the main one.
  altSenderIds: defineString("BEEM_ALT_SENDER_IDS", { default: "" }),
  dlrUrl: defineString("BEEM_DLR_URL", { default: "https://dlrapi.beem.africa/public/v1/delivery-reports" }),
  countryCodes: defineString("BEEM_COUNTRY_CODES", { default: "260" }),
  healthMode: defineString("BEEM_HEALTH_MODE", { default: "probe" }),             // probe | send
  healthMsisdn: defineString("BEEM_HEALTH_TEST_MSISDN", { default: "" }),
  // 11-character SMS Retriever hash of the Android app's signing key; ends fallback OTP SMS so codes fill in by themselves.
  appHash: defineString("OTP_SMS_APP_HASH", { default: "" }),
  // Which route sends the first sign-up code: "sms" (our own code by Beem SMS — delivery reported per message) or
  // "otp" (Beem's OTP service). A resend always switches to the other route.
  otpPrimary: defineString("OTP_PRIMARY_CHANNEL", { default: "sms" }),
};
/**
 * Key that encrypts provider credentials saved from the back office (payment and SMS rails) and Open Network secrets.
 * In the shared list so every function can use the active provider.
 */
export const OPEN_API_ENC_KEY = defineSecret("OPEN_API_ENC_KEY");
/** Secrets that every Beem-calling function must declare. */
export const BEEM_SECRETS = [BEEM_API_KEY, BEEM_SECRET_KEY, OPEN_API_ENC_KEY];

export interface BeemConfig {
  apiKey: string; secretKey: string; appId: number; senderId: string; appName: string; application: string;
  otpBaseUrl: string; smsBaseUrl: string; balanceUrl: string; countryCodes: string[]; healthMode: "probe" | "send"; healthMsisdn: string;
  /** SMS Retriever app hash appended to fallback OTP SMS (optional). */
  appHash?: string;
  /** First route for a code; resends alternate. */
  otpPrimary?: "sms" | "otp";
  /** Beem SMS delivery-report endpoint. */
  dlrUrl?: string;
  /** Alternate Beem sender IDs for re-sending an undelivered code. */
  altSenderIds?: string[];
}

const read = (p: { value(): string }, env: string) => { try { return p.value() || process.env[env] || ""; } catch { return process.env[env] || ""; } };

export function beemConfig(): BeemConfig {
  const appName = read(P.appName, "BEEM_APP_NAME") || "Selonachipa";
  return {
    apiKey: read(BEEM_API_KEY, "BEEM_API_KEY"), secretKey: read(BEEM_SECRET_KEY, "BEEM_SECRET_KEY"),
    appId: Number(read(P.appId, "BEEM_APP_ID")) || 0, senderId: read(P.senderId, "BEEM_SENDER_ID"), appName, application: appName.toLowerCase(),
    otpBaseUrl: read(P.otpBaseUrl, "BEEM_OTP_BASE_URL") || "https://apiotp.beem.africa/v1",
    smsBaseUrl: read(P.smsBaseUrl, "BEEM_SMS_BASE_URL") || "https://apisms.beem.africa/v1",
    balanceUrl: read(P.balanceUrl, "BEEM_BALANCE_URL") || "https://apisms.beem.africa/public/v1/vendors/balance",
    countryCodes: (read(P.countryCodes, "BEEM_COUNTRY_CODES") || "260").split(",").map((s) => s.trim()).filter(Boolean),
    healthMode: read(P.healthMode, "BEEM_HEALTH_MODE") === "send" ? "send" : "probe",
    otpPrimary: read(P.otpPrimary, "OTP_PRIMARY_CHANNEL") === "otp" ? "otp" : "sms",
    healthMsisdn: read(P.healthMsisdn, "BEEM_HEALTH_TEST_MSISDN"),
    appHash: read(P.appHash, "OTP_SMS_APP_HASH"),
    altSenderIds: read(P.altSenderIds, "BEEM_ALT_SENDER_IDS").split(",").map((x) => x.trim()).filter((x) => /^[A-Za-z0-9 .-]{2,11}$/.test(x)).slice(0, 3),
    dlrUrl: read(P.dlrUrl, "BEEM_DLR_URL") || "https://dlrapi.beem.africa/public/v1/delivery-reports",
  };
}

export const configProblem = (c: BeemConfig): string | null =>
  !c.apiKey || !c.secretKey ? "BEEM_API_KEY / BEEM_SECRET_KEY are not set" : !c.appId ? "BEEM_APP_ID is not set" : !c.senderId ? "BEEM_SENDER_ID is not set" : null;

/** HTTP Basic auth header: base64(api_key:secret_key) with Node's Buffer. */
export const authHeader = (c: Pick<BeemConfig, "apiKey" | "secretKey">) => `Basic ${Buffer.from(`${c.apiKey}:${c.secretKey}`).toString("base64")}`;

/**
 * Cleans a number for Beem: strips +, spaces, dashes and brackets; turns a local 0XXXXXXXXX into 260XXXXXXXXX.
 * Returns null unless it is a valid number for a supported country (Zambia: 260 + 9 digits, mobile prefixes 7x/9x).
 */
export function cleanMsisdn(raw: unknown, countryCodes: string[] = ["260"]): string | null {
  let s = String(raw ?? "").replace(/[\s\-+().]/g, "");
  if (!/^\d+$/.test(s)) return null;
  if (s.startsWith("00")) s = s.slice(2);
  if (countryCodes.includes("260")) {
    if (/^0[79]\d{8}$/.test(s)) s = `260${s.slice(1)}`;
    else if (/^[79]\d{8}$/.test(s)) s = `260${s}`;
    if (s.startsWith("260")) return /^260(7[5-7]|9[5-7])\d{7}$/.test(s) ? s : null;
  }
  if (countryCodes.some((cc) => cc !== "260" && s.startsWith(cc)) && s.length >= 10 && s.length <= 15) return s;
  // Launch countries (franchise Phase 8): a valid mobile number there; whether that country is open is checked elsewhere.
  if (s.startsWith("260")) return null;
  const intl = parseInternationalMobile(`+${s}`);
  return intl ? intl.e164.slice(1) : null;
}

/** Admin-screen masking: first 6 and last 3 digits (260977***001). */
export const maskMsisdn = (m: string) => (m.length > 9 ? `${m.slice(0, 6)}${"*".repeat(Math.max(3, m.length - 9))}${m.slice(-3)}` : "***");
