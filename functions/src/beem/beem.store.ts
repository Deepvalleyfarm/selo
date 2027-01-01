/**
 * Persistence for the Beem module. The interface is storage-agnostic so other applications (e.g. Mabala on
 * PostgreSQL + Prisma — see migrations/001_beem_logs.sql) can plug in their own implementation. SeloNaChipa uses
 * Firestore collections with exactly the same field names as the SQL tables: otp_logs, sms_logs.
 */
import { randomUUID } from "node:crypto";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { networkOf } from "../smsala/text";
import { expireCopy } from "../codeCopies";

export interface OtpLog { msisdn: string; pin_id: string | null; event_type: "OTP_REQUESTED" | "OTP_VERIFIED" | "OTP_FAILED"; beem_code: number | null;
  beem_message: string | null; app_context: string; ip_address: string | null; user_agent: string | null; success: boolean; error_detail: string | null }
export interface SmsLog { msisdn: string; event_type: string; message_body: string; beem_code: number | null; beem_message: string | null;
  reference_id: string | null; application: string; success: boolean; error_detail: string | null }
export interface OtpSession { msisdn: string; pinId: string; appContext: string; requestedAt: number; attempts: number; verified: boolean; uid?: string | null;
  /** "local" = Beem's OTP service couldn't send, so SeloNaChipa generated the code and sent it through Beem SMS. */
  mode?: "beem" | "local"; codeSalt?: string; codeHash?: string;
  /** When the fallback code stops working (epoch ms). Not "expiresAt": that name is the Firestore TTL field. */
  codeExpiresAt?: number;
  /** Delivery follow-up for a code sent by SMS: request id for Beem delivery reports, which route sent it, whether the
   *  delivery check is still pending, and the Beem OTP pinId of a backup code sent when the first SMS didn't arrive. */
  smsRequestId?: string | null; sentVia?: string | null; watch?: boolean; delivery?: string | null; backupPinId?: string | null; backupAt?: number | null;
  /** The code, encrypted, so an undelivered SMS can be re-sent unchanged by another route; routes already used; time of the latest send. */
  codeEnc?: string | null; routesTried?: string[]; lastSentAt?: number | null;
  /** The gateway that sent the latest SMS ("env" = deployment Beem, else a railProviders id) and its smsMessages id: delivery is asked there. */
  sentRoute?: string | null; smsMessageRef?: string | null }

export type CodeStat = "sent" | "delivered" | "failed" | "entered"

export interface BeemStore {
  logOtp(e: OtpLog): Promise<void>;
  logSms(e: SmsLog): Promise<void>;
  getSession(msisdn: string): Promise<OtpSession | null>;
  saveSession(s: OtpSession): Promise<void>;
  /** Records one hit in a sliding window and returns the count inside it (including this one). */
  hit(key: string, windowMs: number): Promise<number>;
  /** Removes the most recent hit (a request that sent nothing must not use up the allowance). */
  unhit(key: string): Promise<void>;
  /** Timestamp of the oldest hit still inside the window (null if none). */
  oldest(key: string, windowMs: number): Promise<number | null>;
  /** Daily code results per gateway and network (back office). Never throws. */
  codeStat?(gateway: string, msisdn: string, kinds: CodeStat[]): Promise<void>;
  /** Sessions whose SMS delivery is still being checked. */
  watching(limit?: number): Promise<OtpSession[]>;
}

const day = () => new Date().toISOString().slice(0, 10);

/** `o` gives another purpose its own sessions and limits, apart from sign-up codes. */
export function firestoreStore(db: FirebaseFirestore.Firestore, o: { sessions: string; rate: string } = { sessions: "otp_sessions", rate: "" }): BeemStore {
  const rateRef = (key: string) => db.doc(`otp_rate/${o.rate}${key.replace(/[^\w.:-]/g, "_")}`);
  const stat = (fields: Record<string, number>) => db.doc(`beem_stats/${day()}/shards/${Math.floor(Math.random() * 5)}`)
    .set(Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, FieldValue.increment(v)])), { merge: true })
    .then(() => db.doc(`beem_stats/${day()}`).set({ day: day() }, { merge: true })).catch(() => undefined);
  return {
    async logOtp(e) {
      await db.collection("otp_logs").doc(randomUUID()).set({ ...e, created_at: FieldValue.serverTimestamp() });
      const k = e.event_type === "OTP_REQUESTED" ? (e.success ? "otp_requested" : "otp_request_failed") : e.event_type === "OTP_VERIFIED" ? "otp_verified" : "otp_failed";
      await stat({ [k]: 1, ...(e.beem_code != null ? { [`code_${e.beem_code}`]: 1 } : {}) });
    },
    async logSms(e) {
      await db.collection("sms_logs").doc(randomUUID()).set({ ...e, created_at: FieldValue.serverTimestamp() });
      await stat({ [e.success ? "sms_sent" : "sms_failed"]: 1 });
    },
    async getSession(msisdn) {
      const d = await db.doc(`${o.sessions}/${msisdn}`).get();
      return d.exists ? (d.data() as OtpSession) : null;
    },
    async saveSession(s) {
      const ref = db.doc(`${o.sessions}/${s.msisdn}`), w = db.batch(), until = s.codeExpiresAt ?? 0;
      // The code itself is kept only while it can still be entered.
      const keep = !!s.codeEnc && !s.verified && s.attempts < 3 && until > Date.now();
      w.set(ref, { ...s, ...(s.codeEnc && !keep ? { codeEnc: null } : {}), expiresAt: Timestamp.fromMillis(s.requestedAt + 24 * 3_600_000) });
      if (keep) expireCopy(w, ref, until, ["codeEnc"]);
      await w.commit();
    },
    async hit(key, windowMs) {
      const ref = rateRef(key);
      return db.runTransaction(async (tx) => {
        const now = Date.now();
        const hits = (((await tx.get(ref)).get("hits") as number[] | undefined) ?? []).filter((t) => t > now - windowMs);
        hits.push(now);
        tx.set(ref, { hits: hits.slice(-50), expiresAt: Timestamp.fromMillis(now + windowMs) });
        return hits.length;
      });
    },
    async unhit(key) {
      const ref = rateRef(key);
      await db.runTransaction(async (tx) => { const hits = ((await tx.get(ref)).get("hits") as number[] | undefined) ?? []; hits.pop(); tx.set(ref, { hits }, { merge: true }); });
    },
    async codeStat(gateway, msisdn, kinds) {
      const g = gateway.replace(/[^\w-]/g, "_"), d = day();
      await db.doc(`smsCodeStats/${d}_${Math.floor(Math.random() * 5)}`).set({ day: d, gateways: { [g]: { [networkOf(msisdn)]: Object.fromEntries(kinds.map((k) => [k, FieldValue.increment(1)])) } } }, { merge: true }).catch(() => undefined);
    },
    async watching(limit = 100) {
      return (await db.collection(o.sessions).where("watch", "==", true).limit(limit).get()).docs.map((d) => d.data() as OtpSession);
    },
    async oldest(key, windowMs) {
      const now = Date.now();
      const hits = (((await rateRef(key).get()).get("hits") as number[] | undefined) ?? []).filter((t) => t > now - windowMs);
      return hits.length ? Math.min(...hits) : null;
    },
  };
}

/** In-memory store for unit tests and local runs. */
export function memoryStore(): BeemStore & { otp: OtpLog[]; sms: SmsLog[]; sessions: Map<string, OtpSession>; stats: string[] } {
  const stats: string[] = [];
  const otp: OtpLog[] = [], sms: SmsLog[] = [], sessions = new Map<string, OtpSession>(), hits = new Map<string, number[]>();
  return { otp, sms, sessions, stats,
    async codeStat(g, m, kinds) { for (const k of kinds) stats.push(`${g}:${networkOf(m)}:${k}`); },
    async logOtp(e) { otp.push(e); }, async logSms(e) { sms.push(e); },
    async getSession(m) { return sessions.get(m) ?? null; }, async saveSession(s) { sessions.set(s.msisdn, { ...s }); },
    async hit(k, w) { const now = Date.now(); const h = (hits.get(k) ?? []).filter((t) => t > now - w); h.push(now); hits.set(k, h); return h.length; },
    async unhit(k) { hits.get(k)?.pop(); },
    async watching() { return [...sessions.values()].filter((s) => s.watch).map((s) => ({ ...s })); },
    async oldest(k, w) { const now = Date.now(); const h = (hits.get(k) ?? []).filter((t) => t > now - w); return h.length ? Math.min(...h) : null; } };
}
