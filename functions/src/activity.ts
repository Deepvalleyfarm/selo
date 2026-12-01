/**
 * Platform activity log.
 *
 * Every callable (app and back office) goes through `onCall` below, which records one entry per call in
 * `activityLogs`: who (uid, role, admin, masked number), which function, the outcome (ok / refused / error), the
 * refusal message, duration and — for unexpected crashes — a reference that the user sees instead of "INTERNAL", so
 * support can find the exact error. Request data is never stored (PINs, answers and documents pass through calls).
 *
 * The app also sends its own events (screens, client-side errors) through `app_logEvents` into `appEvents`.
 *
 * Space: `scheduled_archiveLogs` moves entries older than each collection's retention into gzipped NDJSON files in
 * Cloud Storage (archive/<collection>/<date>-<n>.ndjson.gz, listed in `logArchives`) and deletes them from Firestore.
 * `expireAt` + a Firestore TTL policy on activityLogs/appEvents is a safety net if the archiver is ever down.
 */
import { createHash, randomBytes } from "node:crypto";
import { gzipSync } from "node:zlib";
import { getStorage } from "firebase-admin/storage";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { logger } from "firebase-functions/v2";
import { HttpsError, onCall as v2onCall, type CallableOptions, type CallableRequest } from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { db } from "./config";

const DAY = 86_400_000;
/** Polling calls are logged only when they fail, so they don't flood the log. */
const QUIET_WHEN_OK = new Set(["auth_registrationStatus", "app_logEvents", "user_registerFcmToken", "maps_autocomplete", "merchant_dashboard"]);
const disabled = () => !!process.env.VITEST && !process.env.FIRESTORE_EMULATOR_HOST;

export const msisdnKey = (m: string) => createHash("sha256").update(`selo-msisdn:${m}`).digest("hex").slice(0, 24);
const normalise = (v: unknown): string | null => {
  const d = String(v ?? "").replace(/\D/g, "");
  const n = d.startsWith("260") ? d.slice(3) : d.startsWith("0") ? d.slice(1) : d;
  return /^[79]\d{8}$/.test(n) ? `+260${n}` : null;
};
const mask = (m: string) => `${m.slice(0, 6)}***${m.slice(-3)}`;
const fnName = () => process.env.FUNCTION_TARGET ?? process.env.K_SERVICE ?? "callable";

export interface ActivityEntry {
  fn: string; outcome: "ok" | "refused" | "error"; code?: string | null; message?: string | null; ref?: string | null;
  uid?: string | null; role?: string | null; admin?: string | null; msisdn?: string | null; ms?: number; ip?: string | null; source?: string;
  stack?: string | null;
}

/** Writes one entry; never throws (logging must not break the action being logged). */
export async function logActivity(e: ActivityEntry) {
  if (disabled()) return;
  const m = e.msisdn ? normalise(e.msisdn) : null;
  const now = Date.now();
  await db.collection("activityLogs").add({
    ...e, msisdn: m ? mask(m) : null, msisdnKey: m ? msisdnKey(m) : null, message: e.message ? String(e.message).slice(0, 400) : null,
    stack: e.stack ? String(e.stack).slice(0, 2000) : null, source: e.source ?? "app",
    day: new Date(now + 2 * 3_600_000).toISOString().slice(0, 10), at: FieldValue.serverTimestamp(), expireAt: Timestamp.fromMillis(now + 180 * DAY),
  }).catch((err) => logger.warn("activity log write failed", String(err)));
}

type Handler<T, R> = (req: CallableRequest<T>) => R | Promise<R>;
/**
 * Drop-in replacement for firebase-functions' onCall: same options and handler, plus the activity entry and a
 * readable error with a reference for unexpected failures.
 */
export function onCall<T = any, R = any>(a: CallableOptions | Handler<T, R>, b?: Handler<T, R>) {
  const opts: CallableOptions = typeof a === "function" ? {} : a;
  const handler = (typeof a === "function" ? a : b) as Handler<T, R>;
  return v2onCall<T>(opts, async (req: CallableRequest<T>) => {
    const t0 = Date.now(), fn = fnName();
    const who = { uid: req.auth?.uid ?? null, role: (req.auth?.token?.role as string) ?? null, admin: (req.auth?.token?.admin as string) ?? null,
      msisdn: typeof (req.data as any)?.msisdn === "string" ? (req.data as any).msisdn : null, ip: req.rawRequest?.ip ?? null,
      source: req.auth?.token?.admin ? "backoffice" : "app" };
    try {
      const r = await handler(req);
      if (!QUIET_WHEN_OK.has(fn)) await logActivity({ fn, outcome: "ok", ms: Date.now() - t0, ...who });
      return r;
    } catch (e) {
      if (e instanceof HttpsError && e.code !== "internal") {
        await logActivity({ fn, outcome: "refused", code: e.code, message: e.message, ms: Date.now() - t0, ...who });
        throw e;
      }
      const ref = randomBytes(4).toString("hex").toUpperCase();
      const err = e as Error;
      logger.error(`${fn} failed (ref ${ref})`, { ref, fn, uid: who.uid, error: err?.message, stack: err?.stack });
      await logActivity({ fn, outcome: "error", code: (e as any)?.code ?? "internal", message: err?.message ?? String(e), stack: err?.stack ?? null, ref, ms: Date.now() - t0, ...who });
      throw new HttpsError("internal", `Something went wrong on our side (ref ${ref}). Please try again; if it keeps happening, give this reference to SeloNaChipa support.`, { ref });
    }
  });
}

/* ---------------------------------------------------------------- events from the app */

const EVENT_TYPES = new Set(["screen", "action", "error", "crash", "network"]);
/** The app batches its own events (screens opened, taps on key actions, errors shown, crashes) and sends them here. */
export const app_logEvents = onCall({ enforceAppCheck: false }, async (req) => {
  const events = Array.isArray(req.data?.events) ? (req.data.events as any[]).slice(0, 50) : [];
  const device = req.data?.device && typeof req.data.device === "object" ? req.data.device : {};
  const m = normalise(req.data?.msisdn);
  const now = Date.now();
  const batch = db.batch();
  let n = 0;
  for (const e of events) {
    if (!e || !EVENT_TYPES.has(e.type)) continue;
    const at = Number(e.at) > now - 7 * DAY && Number(e.at) <= now + 60_000 ? Number(e.at) : now;
    batch.set(db.collection("appEvents").doc(), {
      type: e.type, name: String(e.name ?? "").slice(0, 80), detail: e.detail == null ? null : String(e.detail).slice(0, 600),
      screen: e.screen == null ? null : String(e.screen).slice(0, 80), uid: req.auth?.uid ?? null, role: (req.auth?.token?.role as string) ?? null,
      msisdn: m ? mask(m) : null, msisdnKey: m ? msisdnKey(m) : null,
      app: String(device.app ?? "").slice(0, 20), os: String(device.os ?? "").slice(0, 20), model: String(device.model ?? "").slice(0, 60),
      at: Timestamp.fromMillis(at), day: new Date(at + 2 * 3_600_000).toISOString().slice(0, 10), expireAt: Timestamp.fromMillis(now + 180 * DAY),
    });
    n++;
  }
  if (n) await batch.commit();
  return { saved: n };
});

/* ---------------------------------------------------------------- archiving */

/** Collection → timestamp field and days kept in Firestore before moving to the archive. Audit trails are archived, never dropped. */
export const RETENTION: { collection: string; field: string; days: number; millis?: boolean }[] = [
  { collection: "activityLogs", field: "at", days: 30 },
  { collection: "appEvents", field: "at", days: 30 },
  { collection: "securityEvents", field: "at", days: 90 },
  { collection: "sms_logs", field: "created_at", days: 90 },
  { collection: "otp_logs", field: "created_at", days: 90 },
  { collection: "openAudit", field: "at", days: 90 },
  { collection: "adminViewLog", field: "at", days: 180 },
  { collection: "behaviourEvents", field: "ts", days: 120, millis: true },
  { collection: "auditLogs", field: "at", days: 365 },
  { collection: "admin_audit_log", field: "at", days: 365 },
  { collection: "orgAudit", field: "at", days: 365 },
  { collection: "integrationLogs", field: "at", days: 90 },
  { collection: "integrationEvents", field: "createdAt", days: 90 },
  { collection: "integrationInbound", field: "at", days: 30 },
];

const plain = (v: any): any => v instanceof Timestamp ? v.toDate().toISOString() : Array.isArray(v) ? v.map(plain)
  : v && typeof v === "object" && !(v instanceof Buffer) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)])) : v;

/** Moves one collection's entries older than its retention to Cloud Storage, in files of up to 5,000 entries. */
export async function archiveCollection(r: typeof RETENTION[number], now = Date.now(), maxFiles = 20) {
  const cutoff = now - r.days * DAY;
  const bound = r.millis ? cutoff : Timestamp.fromMillis(cutoff);
  const bucket = getStorage().bucket(process.env.ARCHIVE_BUCKET || undefined);
  let files = 0, moved = 0;
  while (files < maxFiles) {
    const snap = await db.collection(r.collection).where(r.field, "<", bound).orderBy(r.field).limit(5000).get();
    if (snap.empty) break;
    const lines = snap.docs.map((d) => JSON.stringify({ id: d.id, ...plain(d.data()) })).join("\n") + "\n";
    const gz = gzipSync(Buffer.from(lines));
    const first = snap.docs[0].get(r.field), last = snap.docs[snap.size - 1].get(r.field);
    const iso = (v: any) => new Date(r.millis ? Number(v) : v?.toMillis?.() ?? 0).toISOString();
    const path = `archive/${r.collection}/${iso(first).slice(0, 10)}-${Date.now().toString(36)}.ndjson.gz`;
    await bucket.file(path).save(gz, { contentType: "application/gzip", resumable: false, metadata: { metadata: { entries: String(snap.size), from: iso(first), to: iso(last) } } });
    // Only delete once the file is safely written.
    for (let i = 0; i < snap.docs.length; i += 450) {
      const b = db.batch(); for (const d of snap.docs.slice(i, i + 450)) b.delete(d.ref); await b.commit();
    }
    await db.collection("logArchives").add({ collection: r.collection, path, entries: snap.size, bytes: gz.length, from: iso(first), to: iso(last), at: FieldValue.serverTimestamp() });
    files++; moved += snap.size;
    if (snap.size < 5000) break;
  }
  return { collection: r.collection, moved, files };
}

/** Every night at 03:15 Lusaka: archive old log entries so Firestore only holds recent activity. */
export const scheduled_archiveLogs = onSchedule({ schedule: "15 3 * * *", timeZone: "Africa/Lusaka", timeoutSeconds: 540, memory: "1GiB" }, async () => {
  for (const r of RETENTION) {
    const res = await archiveCollection(r).catch((e) => { logger.error("archive failed", r.collection, String(e)); return null; });
    if (res?.moved) logger.info("archived", res);
  }
});
