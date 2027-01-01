/**
 * BEEM-OTP-001 · Module 1: mobile number verification with Beem OTP.
 *
 * request(): validate + clean the number → rate limits (3 per number per 10 min, 10 per IP per 10 min) →
 *            POST {otpBaseUrl}/request {appId, msisdn} → store pinId against the number → { pinId, expiresInSeconds }.
 * verify():  the pinId must be the one issued to that number (prevents PIN hijacking) → POST /verify {pinId, pin}
 *            → 117 marks the number verified. The PIN itself is never stored, logged or returned.
 *
 * When another gateway (e.g. SMSala) is active for the number's network, codes and resends go by SMS through it and its backup only; Beem's OTP
 * service is used only if Beem is the active gateway or the chosen backup. A resend then repeats the same code.
 */
import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { BEEM_OTP_CODES, HTTP_ERRORS } from "./beem.codes";
import { BeemSmsService } from "./beem-sms.service";
import { OPEN_API_ENC_KEY, beemConfig, cleanMsisdn, configProblem, type BeemConfig } from "./beem.config";
import { decrypt, encrypt } from "../open/crypto";
import { beemCode, beemRequest } from "./beem.http";
import type { BeemStore, CodeStat, OtpSession } from "./beem.store";

/** How long a Beem-issued PIN stays valid (Beem app setting); the fallback code lasts LOCAL_CODE_MINUTES. */
export const OTP_EXPIRES_IN_SECONDS = 300;

export const MAX_PER_NUMBER = 3, MAX_PER_IP = 10, WINDOW_MS = 10 * 60_000;
/** A new SMS is only sent once the previous code is this old; earlier requests get the same code back. */
export const RESEND_AFTER_SECONDS = 60;
/** Fallback codes (generated here when Beem's OTP service can't send): same life and attempts as Beem app 4513. */
export const LOCAL_CODE_MINUTES = 10, LOCAL_MAX_ATTEMPTS = 3;
const hashCode = (salt: string, code: string) => createHash("sha256").update(`${salt}:${code}`).digest("hex");
/** OTP_SMS_APP_HASH may list several hashes (comma-separated) while installs signed with an older key still exist. */
export const appHashes = (raw?: string) => (raw ?? "").split(",").map((h) => h.trim()).filter((h) => /^[A-Za-z0-9+/]{11}$/.test(h)).slice(0, 2);
export const localOtpText = (code: string, appHash?: string) => {
  const hashes = appHashes(appHash);
  return `Your Selonachipa verification code is ${code}. It expires in ${LOCAL_CODE_MINUTES} minutes. Don't share it with anyone.${hashes.length ? `\n\n${hashes.join(" ")}` : ""}`;
};
/** Beem OTP failures where a code sent through Beem SMS still reaches the user (not bad numbers or bad keys). */
export const shouldFallback = (failKey: string | null, code: number | null, hasPinId: boolean) =>
  failKey === "NETWORK" || failKey === "SERVER" || (!failKey && !hasPinId && (code == null || [100, 101, 104, 106, 107, 108].includes(code)));
type SmsSender = (to: string, text: string, ref: string) => Promise<{ success: boolean; error?: string; requestId?: string; provider?: string; routeId?: string;
  /** It may already have been sent. */ unconfirmed?: boolean; messageRef?: string; /** Every route it was given to. */ tried?: string[] }>;
export interface ResendRoute { id: string; label: string; send: (to: string, text: string, ref: string) => Promise<{ ok: boolean; error?: string; requestId?: string; unconfirmed?: boolean; messageRef?: string }> }
export interface OtpExtras {
  /** Other SMS routes for re-sending an undelivered code (default: back office providers + Beem alternate senders). */
  routes?: (msisdn: string) => Promise<ResendRoute[]>;
  /** Is Beem the gateway for this number, and may its OTP service be used? (default: the SMS route chosen in the back office) */
  role?: (msisdn: string) => Promise<{ active: boolean; allowed: boolean }>;
  /** Delivery report from the gateway that sent the code; "beem" = ask Beem here. */
  delivery?: (q: { providerId: string; msisdn: string; requestId?: string | null; messageRef?: string | null }) => Promise<{ state: "delivered" | "failed" | "pending"; raw: string } | "beem" | null>;
  /** Encrypt / decrypt the code kept for re-sending (default: the provider-credential key). */
  seal?: (s: string) => string; open?: (s: string) => string;
  /** The SMS wording (default: the sign-up text). */
  text?: (code: string, appHash?: string) => string;
}
/** A code sent by SMS with no delivery confirmation after this long (and not yet entered) gets a backup by Beem OTP. */
export const BACKUP_AFTER_SECONDS = 90;
/** Delivery reports aren't asked for before this. */
export const DLR_FIRST_CHECK_SECONDS = 30;
/** Beem delivery-report status → delivered / failed / pending. */
export const dlrState = (status: unknown): "delivered" | "failed" | "pending" => {
  const v = String(status ?? "").toUpperCase();
  if (/^DELIVERED|DELIVRD|^SUCCESS/.test(v)) return "delivered";
  if (/UNDELIV|FAIL|REJECT|EXPIRE|UNDELIVERABLE|BLACKLIST|DND|INVALID/.test(v)) return "failed";
  return "pending";
};
const minutesText = (s: number) => { const m = Math.max(1, Math.ceil(s / 60)); return `${m} minute${m === 1 ? "" : "s"}`; };

export interface Meta { ip?: string | null; userAgent?: string | null; uid?: string | null }
export type OtpError = { success: false; reason: string; message: string; beemCode?: number | null; retryAfterSeconds?: number };
export type RequestResult = { success: true; pinId: string; expiresInSeconds: number; resendAfterSeconds: number; msisdn: string; reused?: boolean } | OtpError;
export type VerifyResult = { success: true; msisdn: string; appContext: string } | OtpError;

/**
 * Transport-level failure, or null when Beem's own answer code should decide. Beem returns its OTP result codes
 * (102 invalid number, 114 wrong PIN, 115 expired…) with HTTP 4xx such as 403, so a 401/403 only means bad
 * credentials when the body carries no recognised Beem code.
 */
function httpFailure(r: { status: number; network: boolean }, code: number | null = null): { key: keyof typeof HTTP_ERRORS; detail: string } | null {
  if (r.network) return { key: "NETWORK", detail: "network error or timeout (after retry)" };
  if (code != null && BEEM_OTP_CODES[code]) return null;
  if (r.status === 401 || r.status === 403) return { key: "AUTH", detail: `HTTP ${r.status} from Beem OTP` };
  if (r.status >= 500) return { key: "SERVER", detail: `HTTP ${r.status}` };
  return null;
}

export class BeemOtpService {
  private sms: SmsSender;
  private extras: Required<OtpExtras>;
  constructor(private store: BeemStore, private cfg: () => BeemConfig = beemConfig, sms?: SmsSender, extras: OtpExtras = {}) {
    const key = () => { try { return OPEN_API_ENC_KEY.value() || process.env.OPEN_API_ENC_KEY || ""; } catch { return process.env.OPEN_API_ENC_KEY ?? ""; } };
    this.extras = {
      routes: extras.routes ?? (async (n) => (await (await import("../rails/sms")).smsRoutes(n)).map((r) => ({ id: r.id, label: r.label,
        send: async (to: string, text: string, ref: string) => r.send({ to, text, eventType: "OTP_REQUESTED", referenceId: ref, sensitive: true }) }))),
      role: extras.role ?? (async (n) => (await import("../rails/sms")).beemRole(n)),
      delivery: extras.delivery ?? (async (q) => (await import("../rails/sms")).railDelivery(q)),
      seal: extras.seal ?? ((x) => encrypt(x, key())),
      text: extras.text ?? localOtpText,
      open: extras.open ?? ((x) => decrypt(x, key())),
    };
    const svc = new BeemSmsService(store, cfg);
    // Sign-up codes follow the SMS provider chosen in the back office; deployment Beem when none is chosen.
    this.sms = sms ?? (async (to, text, ref) => {
      // Outside Zambia: only the recipient country's own SMS setup (franchise Phase 8), never the Zambian routes.
      if (!to.replace(/\D/g, "").startsWith("260")) {
        const c = await (await import("../country/routing")).countrySendSms(`+${to.replace(/\D/g, "")}`, text, { eventType: "OTP_REQUESTED", referenceId: ref, sensitive: true }).catch(() => null);
        return c ? { success: c.ok, error: c.error, requestId: c.requestId, provider: c.provider, routeId: c.providerId ?? "country", unconfirmed: c.unconfirmed, messageRef: c.messageRef } : { success: false, error: "country_not_configured", provider: "none", routeId: "none" };
      }
      const routed = await (await import("../rails/sms")).railSendSms({ to, text, eventType: "OTP_REQUESTED", referenceId: ref, sensitive: true }).catch(() => null);
      if (routed) return { success: routed.ok, error: routed.error, requestId: routed.requestId, provider: routed.provider, routeId: routed.providerId,
        unconfirmed: routed.unconfirmed, messageRef: routed.messageRef, tried: routed.tried };
      const r = await svc.send({ to, message: text, eventType: "OTP_REQUESTED", referenceId: ref, sensitive: true });
      return { success: r.success, error: r.error, requestId: r.requestId, provider: "beem", routeId: "env" };
    });
  }

  private async stat(gateway: string | null | undefined, msisdn: string, ...kinds: CodeStat[]) {
    // Beem's alternate sender IDs ("env:NAME") count as Beem.
    if (msisdn.startsWith("260")) await this.store.codeStat?.((gateway || "env").split(":")[0], msisdn, kinds).catch(() => undefined);
  }

  async request(rawMsisdn: unknown, appContext: string, meta: Meta = {}): Promise<RequestResult> {
    const cfg = this.cfg();
    const ctx = String(appContext || "signup").slice(0, 50);
    const msisdn = cleanMsisdn(rawMsisdn, cfg.countryCodes);
    const base = { msisdn: msisdn ?? String(rawMsisdn ?? "").replace(/\D/g, "").slice(0, 20), pin_id: null, event_type: "OTP_REQUESTED" as const,
      app_context: ctx, ip_address: meta.ip ?? null, user_agent: meta.userAgent?.slice(0, 300) ?? null };
    if (!msisdn) {
      await this.store.logOtp({ ...base, beem_code: null, beem_message: null, success: false, error_detail: "invalid_format (rejected before Beem)" });
      return { success: false, reason: "invalid_number", message: BEEM_OTP_CODES[102].user };
    }
    // Outside Zambia codes go only by SMS through the country's own setup (Beem OTP isn't used there).
    const foreign = !msisdn.startsWith("260");
    const beem = foreign ? { active: false, allowed: false } : await this.extras.role(msisdn);
    const problem = beem.allowed ? configProblem(cfg) : null;
    // Another SMS provider is chosen in the back office and Beem isn't its backup, or Beem isn't configured: codes go out by SMS only.
    const railOnly = !beem.allowed || (problem ? !beem.active || await import("../rails/sms").then((m) => m.smsRailActive(msisdn)).catch(() => false) : false);
    if (problem && !railOnly) {
      await this.store.logOtp({ ...base, beem_code: null, beem_message: null, success: false, error_detail: `config: ${problem}` });
      return { success: false, reason: "config", message: HTTP_ERRORS.CONFIG.user };
    }
    // Same screen opened again (back/next, rotation, app reloaded): hand back the code already on its way instead of
    // sending another SMS, until the resend window has passed.
    const existing = await this.store.getSession(msisdn);
    if (existing && !existing.verified && existing.appContext === ctx) {
      const age = (Date.now() - existing.requestedAt) / 1000;
      // The code already sent stays valid for its full life; only the resend button waits for the window.
      const validUntil = existing.mode === "local" ? (existing.codeExpiresAt ?? 0) : existing.requestedAt + OTP_EXPIRES_IN_SECONDS * 1000;
      if (age < RESEND_AFTER_SECONDS) return { success: true, pinId: existing.pinId, expiresInSeconds: Math.max(1, Math.ceil((validUntil - Date.now()) / 1000)),
        resendAfterSeconds: Math.max(1, Math.ceil(RESEND_AFTER_SECONDS - age)), msisdn, reused: true };
    }
    const nKey = `n:${msisdn}`, ipKey = meta.ip ? `ip:${meta.ip}` : null;
    const perNumber = await this.store.hit(nKey, WINDOW_MS);
    const perIp = ipKey ? await this.store.hit(ipKey, WINDOW_MS) : 0;
    if (perNumber > MAX_PER_NUMBER || perIp > MAX_PER_IP) {
      // The refused attempt itself doesn't count, so the wait never grows.
      await this.store.unhit(nKey); if (ipKey) await this.store.unhit(ipKey);
      const key = perNumber > MAX_PER_NUMBER ? nKey : ipKey!;
      const first = await this.store.oldest(key, WINDOW_MS);
      const wait = Math.max(30, Math.ceil(((first ?? Date.now()) + WINDOW_MS - Date.now()) / 1000));
      await this.store.logOtp({ ...base, beem_code: null, beem_message: null, success: false, error_detail: perNumber > MAX_PER_NUMBER ? "rate_limited:number" : "rate_limited:ip" });
      return { success: false, reason: "rate_limited", message: `Too many codes requested for this number. Try again in ${minutesText(wait)}.`, retryAfterSeconds: wait };
    }

    // Route (Beem active): the configured first channel for a new code; a resend uses the other one, so a number one route can't
    // reach still gets a code by the other.
    const prev = existing && !existing.verified && existing.appContext === ctx ? (existing.mode === "local" ? "sms" : "otp") : null;
    const channel: "sms" | "otp" = railOnly || !beem.active ? "sms" : prev ? (prev === "sms" ? "otp" : "sms") : (cfg.otpPrimary ?? "sms");
    if (channel === "sms") {
      // Another gateway: a resend repeats the code already sent while it is still valid, so a late SMS never carries a dead code.
      const viaSms = await this.sendOwnCode(msisdn, ctx, meta, base, "primary", !beem.active && prev === "sms" ? existing : null);
      if (viaSms.success || railOnly) { if (!viaSms.success) { await this.store.unhit(nKey); if (ipKey) await this.store.unhit(ipKey); } return viaSms; }
    }
    const r = await beemRequest("POST", `${cfg.otpBaseUrl}/request`, cfg, { appId: cfg.appId, msisdn });
    const { code, message } = beemCode(r.body);
    const fail = httpFailure(r, code);
    const pinId: string | undefined = r.body?.data?.pinId ?? r.body?.pinId ?? r.body?.data?.data?.pinId ?? r.body?.data?.pin_id ?? undefined;
    if ((fail || !pinId) && shouldFallback(fail?.key ?? null, code, !!pinId) && channel !== "sms") {
      // Beem's OTP channel didn't deliver: our own code through Beem SMS (works on the same account).
      const raw = r.body ? JSON.stringify(r.body).slice(0, 200) : "";
      const why = `${fail?.detail ?? `Beem OTP code ${code ?? "none"}${pinId ? "" : ", no pinId"}`}${raw ? ` · Beem said: ${raw}` : ""}`;
      const viaSms = await this.sendOwnCode(msisdn, ctx, meta, base, `OTP service fallback: ${why}`);
      if (viaSms.success) return viaSms;
      await this.store.unhit(nKey); if (ipKey) await this.store.unhit(ipKey);
      return { ...viaSms, beemCode: code } as RequestResult;
    }
    if (fail || !pinId) {
      // No SMS went out: don't let this attempt use up the number's allowance.
      await this.store.unhit(nKey); if (ipKey) await this.store.unhit(ipKey);
      const info = fail ? HTTP_ERRORS[fail.key] : (code != null && BEEM_OTP_CODES[code]) || HTTP_ERRORS.SERVER;
      const raw = r.body ? JSON.stringify(r.body).slice(0, 300) : "";
      await this.stat("beem_otp", msisdn, "sent", "failed");
      await this.store.logOtp({ ...base, beem_code: code, beem_message: message || info.meaning, success: false,
        error_detail: `${fail?.detail ?? `${info.meaning}${r.status ? ` (HTTP ${r.status})` : ""}`}${raw ? ` · Beem said: ${raw}` : ""}` });
      return { success: false, reason: fail ? fail.key.toLowerCase() : `beem_${code ?? "unknown"}`, message: info.user || HTTP_ERRORS.SERVER.user, beemCode: code };
    }
    await this.store.saveSession({ msisdn, pinId, appContext: ctx, requestedAt: Date.now(), attempts: 0, verified: false, uid: meta.uid ?? null });
    await this.store.logOtp({ ...base, pin_id: pinId, beem_code: code ?? 100, beem_message: message || "SMS sent successfully", success: true, error_detail: null });
    await this.stat("beem_otp", msisdn, "sent");
    return { success: true, pinId, expiresInSeconds: OTP_EXPIRES_IN_SECONDS, resendAfterSeconds: RESEND_AFTER_SECONDS, msisdn };
  }

  /** Our own 6-digit code by SMS (sender ID, delivery reported per message, app hash for auto-fill). */
  private async sendOwnCode(msisdn: string, ctx: string, meta: Meta, base: Record<string, unknown>, note: string, repeat: OtpSession | null = null): Promise<RequestResult> {
    const cfg = this.cfg();
    const old = repeat && Date.now() < (repeat.codeExpiresAt ?? 0) && repeat.attempts < LOCAL_MAX_ATTEMPTS ? this.openCode(repeat) : "";
    const otp = old || String(randomInt(0, 1_000_000)).padStart(6, "0");
    const salt = old ? repeat!.codeSalt! : randomBytes(8).toString("hex");
    const localId = old ? repeat!.pinId : `local-${randomBytes(12).toString("hex")}`;
    const sent = await this.sms(msisdn, this.extras.text(otp, cfg.appHash), localId);
    const tried = sent.tried ?? [sent.routeId ?? "env"], last = sent.routeId ?? "env";
    for (const g of tried) await this.stat(g, msisdn, "sent", ...(g !== last || (!sent.success && !sent.unconfirmed) ? ["failed" as const] : []));
    // Unconfirmed: the SMS may well arrive, so the code must work and the user gets the code screen.
    if (sent.success || sent.unconfirmed) {
      const now = Date.now();
      await this.store.saveSession({ msisdn, pinId: localId, appContext: ctx, requestedAt: now, attempts: old ? repeat!.attempts : 0, verified: false, uid: meta.uid ?? null,
        mode: "local", codeSalt: salt, codeHash: hashCode(salt, otp), codeExpiresAt: now + LOCAL_CODE_MINUTES * 60_000,
        // Watched until delivered or entered; a Beem OTP backup follows if it doesn't arrive (see checkDelivery).
        smsRequestId: sent.requestId ?? null, sentVia: sent.provider ?? null, watch: true, delivery: sent.unconfirmed ? "unconfirmed" : null, backupPinId: old ? repeat!.backupPinId ?? null : null, backupAt: old ? repeat!.backupAt ?? null : null,
        codeEnc: old ? repeat!.codeEnc : (() => { try { return this.extras.seal(otp); } catch { return null; } })(), routesTried: tried, lastSentAt: now, sentRoute: last, smsMessageRef: sent.messageRef ?? null });
      await this.store.logOtp({ ...(base as any), pin_id: localId, beem_code: 100, beem_message: `${old ? "Same code sent again" : "Sent"} via ${sent.provider ?? "Beem"} SMS${sent.requestId ? ` (request ${sent.requestId})` : ""}`,
        success: true, error_detail: sent.unconfirmed ? `not confirmed by the gateway: ${sent.error ?? "no answer"}` : note === "primary" ? null : note });
      return { success: true, pinId: localId, expiresInSeconds: LOCAL_CODE_MINUTES * 60, resendAfterSeconds: RESEND_AFTER_SECONDS, msisdn };
    }
    await this.store.logOtp({ ...(base as any), beem_code: null, beem_message: `${sent.provider && sent.provider !== "beem" ? sent.provider : "Beem"} SMS failed`, success: false, error_detail: `${note} · SMS failed: ${sent.error ?? "unknown"}` });
    return { success: false, reason: "sms_failed", message: "We couldn't send an SMS right now. Please try again in a minute." };
  }

  /** The code kept (encrypted) for re-sending, or "" when it can't be read. */
  private openCode(s: OtpSession): string {
    try { const c = s.codeEnc ? this.extras.open(s.codeEnc) : ""; return /^\d{6}$/.test(c) ? c : ""; } catch { return ""; }
  }

  async verify(pinId: unknown, pin: unknown, rawMsisdn: unknown, meta: Meta = {}): Promise<VerifyResult> {
    const cfg = this.cfg();
    const msisdn = cleanMsisdn(rawMsisdn, cfg.countryCodes);
    const id = String(pinId ?? "").trim().slice(0, 100);
    const code6 = String(pin ?? "").replace(/\D/g, "");
    const base = { msisdn: msisdn ?? "", pin_id: id || null, app_context: "signup", ip_address: meta.ip ?? null, user_agent: meta.userAgent?.slice(0, 300) ?? null };
    if (!msisdn || !id || code6.length < 4 || code6.length > 8) return { success: false, reason: "invalid_input", message: "Enter the 6-digit code." };
    const session = await this.store.getSession(msisdn);
    if (!session || session.pinId !== id) {
      await this.store.logOtp({ ...base, event_type: "OTP_FAILED", beem_code: null, beem_message: null, success: false, error_detail: "pinId does not belong to this number" });
      return { success: false, reason: "session_mismatch", message: BEEM_OTP_CODES[113].user };
    }
    base.app_context = session.appContext;
    if (session.mode === "local") return this.verifyLocal(session, code6, base);
    if (session.verified) return { success: false, reason: "beem_118", message: BEEM_OTP_CODES[118].user, beemCode: 118 };

    const r = await beemRequest("POST", `${cfg.otpBaseUrl}/verify`, cfg, { pinId: id, pin: code6 });
    const { code, message } = beemCode(r.body);
    const fail = httpFailure(r, code);
    if (!fail && code === 117) {
      await this.store.saveSession({ ...session, verified: true, attempts: session.attempts + 1 });
      await this.store.logOtp({ ...base, event_type: "OTP_VERIFIED", beem_code: 117, beem_message: message || "Valid Pin", success: true, error_detail: null });
      await this.stat("beem_otp", msisdn, "delivered", "entered");
      return { success: true, msisdn, appContext: session.appContext };
    }
    await this.store.saveSession({ ...session, attempts: session.attempts + 1 });
    const info = fail ? HTTP_ERRORS[fail.key] : (code != null && BEEM_OTP_CODES[code]) || HTTP_ERRORS.SERVER;
    await this.store.logOtp({ ...base, event_type: "OTP_FAILED", beem_code: code, beem_message: message || info.meaning, success: false, error_detail: fail?.detail ?? info.meaning });
    return { success: false, reason: fail ? fail.key.toLowerCase() : `beem_${code ?? "unknown"}`, message: info.user || HTTP_ERRORS.SERVER.user, beemCode: code };
  }

  /** Checks a fallback code: 10-minute life, 3 attempts, compared as salted hashes in constant time. */
  private async verifyLocal(session: OtpSession, code6: string, base: Record<string, unknown>): Promise<VerifyResult> {
    const fail = async (c: number, detail: string): Promise<VerifyResult> => {
      await this.store.logOtp({ ...(base as any), event_type: "OTP_FAILED", beem_code: c, beem_message: BEEM_OTP_CODES[c].meaning, success: false, error_detail: `fallback code: ${detail}` });
      return { success: false, reason: `beem_${c}`, message: BEEM_OTP_CODES[c].user, beemCode: c };
    };
    if (session.verified) return fail(118, "already used");
    const done = async (how: string): Promise<VerifyResult> => {
      await this.store.saveSession({ ...session, verified: true, watch: false, attempts: session.attempts + 1 });
      await this.store.logOtp({ ...(base as any), event_type: "OTP_VERIFIED", beem_code: 117, beem_message: `Valid Pin (${how})`, success: true, error_detail: null });
      // A code that was entered was delivered, whether or not the report has come in.
      const backup = how !== "SMS code";
      await this.stat(backup ? "beem_otp" : session.sentRoute, session.msisdn, ...(backup || session.delivery !== "delivered" ? ["delivered" as const] : []), "entered");
      return { success: true, msisdn: session.msisdn, appContext: session.appContext };
    };
    const live = Date.now() <= (session.codeExpiresAt ?? 0) && session.attempts < LOCAL_MAX_ATTEMPTS;
    const a = Buffer.from(hashCode(session.codeSalt ?? "", code6)), b = Buffer.from(session.codeHash ?? "");
    if (live && a.length === b.length && timingSafeEqual(a, b)) return done("SMS code");
    // The first SMS didn't arrive and a backup went out by Beem OTP: that code works under the same pinId the app holds.
    if (session.backupPinId) {
      const cfg = this.cfg();
      const r = await beemRequest("POST", `${cfg.otpBaseUrl}/verify`, cfg, { pinId: session.backupPinId, pin: code6 });
      const { code } = beemCode(r.body);
      if (!httpFailure(r, code) && code === 117) return done("backup code via Beem OTP");
      if (!live) {
        await this.store.saveSession({ ...session, attempts: session.attempts + 1 });
        const c = code != null && BEEM_OTP_CODES[code] ? code : 114;
        return fail(c, `backup code: Beem ${code ?? "no code"}`);
      }
    }
    if (Date.now() > (session.codeExpiresAt ?? 0)) return fail(115, "expired");
    if (session.attempts >= LOCAL_MAX_ATTEMPTS) return fail(116, "attempts exceeded");
    const attempts = session.attempts + 1;
    await this.store.saveSession({ ...session, attempts });
    return fail(attempts >= LOCAL_MAX_ATTEMPTS ? 116 : 114, "wrong code");
  }

  /**
   * Runs every minute. For each code sent by SMS and not yet entered: asks the gateway that sent it for its delivery
   * report. If the network reports it undelivered, or there is still no confirmation after BACKUP_AFTER_SECONDS, the same
   * code goes out by the next allowed route (rails/sms smsRoutes), then a backup code by Beem OTP if Beem may be used.
   * The app keeps its pinId, so installed versions need no update.
   */
  async checkDelivery(now = Date.now()): Promise<{ checked: number; delivered: number; resends: number; backups: number }> {
    const cfg = this.cfg();
    const out = { checked: 0, delivered: 0, resends: 0, backups: 0 };
    for (const w of await this.store.watching()) {
      const s = (await this.store.getSession(w.msisdn)) ?? w;
      const age = (now - s.requestedAt) / 1000;
      // Asking a gateway takes time: never overwrite a code that was entered or sent again meanwhile.
      const patch = async (extra: Partial<OtpSession>) => {
        const cur = (await this.store.getSession(s.msisdn)) ?? s;
        if (cur.pinId === s.pinId && !cur.verified && cur.lastSentAt === s.lastSentAt) await this.store.saveSession({ ...cur, ...extra });
      };
      const stop = (extra: Partial<OtpSession> = {}) => patch({ ...extra, watch: false });
      // Codes outside Zambia went through the country's own SMS setup (with its own failover): no Zambian re-send routes.
      if (s.verified && s.watch) { await this.store.saveSession({ ...s, watch: false }); continue; }
      if (!s.watch || s.verified || s.mode !== "local" || s.backupPinId || s.pinId !== w.pinId || age > LOCAL_CODE_MINUTES * 60 || !s.msisdn.startsWith("260")) { await stop(); continue; }
      const since = (now - (s.lastSentAt ?? s.requestedAt)) / 1000;
      if (since < DLR_FIRST_CHECK_SECONDS) continue;
      out.checked++;
      let state: "delivered" | "failed" | "pending" | null = null, raw = "";
      const sentBy = s.sentRoute || s.routesTried?.at(-1) || "env";
      const report = await this.extras.delivery({ providerId: sentBy, msisdn: s.msisdn, requestId: s.smsRequestId, messageRef: s.smsMessageRef }).catch(() => null);
      if (report && report !== "beem") { state = report.state; raw = report.raw; }
      if (report === "beem" && s.smsRequestId && cfg.dlrUrl && !configProblem(cfg)) {
        const r = await beemRequest("GET", `${cfg.dlrUrl}?dest_addr=${encodeURIComponent(s.msisdn)}&request_id=${encodeURIComponent(s.smsRequestId)}`, cfg);
        const rows: any[] = Array.isArray(r.body) ? r.body : Array.isArray(r.body?.data) ? r.body.data : r.body?.status ? [r.body] : [];
        const row = rows.find((x) => String(x?.dest_addr ?? x?.msisdn ?? s.msisdn).replace(/\D/g, "").endsWith(s.msisdn.slice(-9))) ?? rows[0];
        if (r.ok && row) { state = dlrState(row.status ?? row.delivery_status); raw = String(row.status ?? row.delivery_status ?? ""); }
      }
      if (state === "delivered") { out.delivered++; await this.stat(sentBy, s.msisdn, "delivered"); await stop({ delivery: "delivered" }); continue; }
      if (state !== "failed" && since < BACKUP_AFTER_SECONDS) { if (state) await patch({ delivery: state }); continue; }
      if (state === "failed" && s.delivery !== "failed") await this.stat(sentBy, s.msisdn, "failed");
      const why = state === "failed" ? `SMS via ${s.sentVia ?? "Beem"} not delivered (${raw || "failed"})` : `no delivery confirmation from ${s.sentVia ?? "Beem"} after ${Math.round(since)} s`;
      // 1) The same code again through the next SMS route not yet tried (another provider, or another sender ID).
      const ownCode = this.openCode(s);
      if (ownCode) {
        const tried = new Set(s.routesTried ?? []);
        const routes = (await this.extras.routes(s.msisdn).catch(() => [] as ResendRoute[])).filter((r) => !tried.has(r.id));
        let resent = false;
        for (const rt of routes) {
          tried.add(rt.id);
          const r = await rt.send(s.msisdn, this.extras.text(ownCode, cfg.appHash), s.pinId).catch((e) => ({ ok: false, error: String(e?.message ?? e) } as Awaited<ReturnType<ResendRoute["send"]>>));
          const logBase = { msisdn: s.msisdn, pin_id: s.pinId, event_type: "OTP_REQUESTED" as const, app_context: s.appContext, ip_address: null, user_agent: null };
          await this.stat(rt.id, s.msisdn, "sent", ...(r.ok || r.unconfirmed ? [] : ["failed" as const]));
          if (r.ok || r.unconfirmed) {
            const cur = (await this.store.getSession(s.msisdn)) ?? s;
            if (cur.pinId === s.pinId && !cur.verified) await this.store.saveSession({ ...cur, routesTried: [...tried], smsRequestId: r.requestId ?? null, sentVia: rt.label,
              lastSentAt: now, delivery: r.unconfirmed ? "unconfirmed" : null, watch: true, sentRoute: rt.id, smsMessageRef: r.messageRef ?? null, codeExpiresAt: Math.max(cur.codeExpiresAt ?? 0, now + 5 * 60_000) });
            await this.store.logOtp({ ...logBase, beem_code: 100, beem_message: `Same code re-sent via ${rt.label}${r.requestId ? ` (request ${r.requestId})` : ""}`, success: true, error_detail: `re-send: ${why}` });
            out.resends++; resent = true; break;
          }
          await this.store.logOtp({ ...logBase, beem_code: null, beem_message: null, success: false, error_detail: `re-send via ${rt.label} failed (${why}): ${r.error ?? "unknown"}` });
        }
        if (resent) continue;
        await patch({ routesTried: [...tried] });
      }
      // 2) Every SMS route tried: a backup code from Beem's OTP service, only if Beem is the active gateway or the backup.
      const role = await this.extras.role(s.msisdn);
      if (!role.allowed && state === "pending") { await patch({ delivery: "pending" }); continue; } // nothing else may send it: keep asking until the code expires
      if (!role.allowed || configProblem(cfg)) { await stop({ delivery: state ?? "unconfirmed" }); continue; }
      const r = await beemRequest("POST", `${cfg.otpBaseUrl}/request`, cfg, { appId: cfg.appId, msisdn: s.msisdn });
      const { code, message } = beemCode(r.body);
      const pinId: string | undefined = r.body?.data?.pinId ?? r.body?.pinId ?? r.body?.data?.data?.pinId ?? r.body?.data?.pin_id ?? undefined;
      const base = { msisdn: s.msisdn, pin_id: s.pinId, event_type: "OTP_REQUESTED" as const, app_context: s.appContext, ip_address: null, user_agent: null };
      await this.stat("beem_otp", s.msisdn, "sent", ...(pinId && !httpFailure(r, code) ? [] : ["failed" as const]));
      if (pinId && !httpFailure(r, code)) {
        out.backups++;
        // Fresh read so a verify that landed meanwhile isn't overwritten.
        const cur = (await this.store.getSession(s.msisdn)) ?? s;
        if (cur.pinId === s.pinId && !cur.verified) await this.store.saveSession({ ...cur, backupPinId: pinId, backupAt: now, watch: false, delivery: state ?? "unconfirmed",
          codeExpiresAt: Math.max(cur.codeExpiresAt ?? 0, now + OTP_EXPIRES_IN_SECONDS * 1000) });
        await this.store.logOtp({ ...base, beem_code: code ?? 100, beem_message: message || "Backup code sent via Beem OTP", success: true, error_detail: `backup: ${why}` });
      } else {
        await stop({ delivery: state ?? "unconfirmed" });
        await this.store.logOtp({ ...base, beem_code: code, beem_message: message || null, success: false,
          error_detail: `backup via Beem OTP failed (${why}): HTTP ${r.status}${r.body ? ` · ${JSON.stringify(r.body).slice(0, 200)}` : ""}` });
      }
    }
    return out;
  }
}
