/**
 * Opt-in pickup SMS (orders and parcels) with SMS-failure tracking and buyer re-engagement coupons.
 *
 *  - Checkout / parcel creation: "Text me when it's picked up" adds a separate K1.50 line (config pickupSmsFeeNgwee).
 *    An SMS coupon waives it: the fee line stays and a matching "SMS coupon" discount line cancels it.
 *  - Rider pickup (rider_markCollected / rider_confirmPickup) calls sendPickupSms(): claimed in a transaction, so a
 *    retried pickup never sends twice. The ETA is the order's existing estimate, else rider location → drop-off.
 *  - A charged SMS that the gateway didn't accept is recorded in smsFailures/{kind_id}; pickup is never blocked and
 *    nothing is refunded or re-charged automatically.
 *  - Admin (finance / support / super admin) issues one coupon per failure, worth what was charged, and texts it.
 *    Coupons last 30 days, are single-use, and get one reminder 10 days before they expire (scheduled job).
 */
import { FieldValue, type Transaction } from "firebase-admin/firestore";
import { logger } from "firebase-functions/v2";
import { HttpsError } from "firebase-functions/v2/https";
import { onCall } from "./activity";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { db, loadConfig } from "./config";
import { routeDistance } from "./geo";
import { sendTemplate } from "./sms";
import { requireAdmin, requireUser, str } from "./util";

export const COUPON_DAYS = 30, REMINDER_DAYS_BEFORE = 10;
const DAY = 86_400_000;
export type Kind = "order" | "parcel";
export type CouponStatus = "ISSUED" | "SENT" | "REDEEMED" | "EXPIRED";
export interface SmsCoupon {
  code: string; buyerUid: string | null; buyerMsisdn: string; buyerName: string; amountNgwee: number; failureId: string; sourceKind: Kind; sourceId: string;
  status: CouponStatus; issuedAt: number; expiresAt: number; issuedBy: string;
  sentStatus: "NOT_SENT" | "SENT" | "FAILED"; sentAt: number | null; sendError: string | null;
  redeemedAt: number | null; redeemedKind: Kind | null; redeemedRef: string | null; reminderAt: number | null; reminderStatus: "SENT" | "FAILED" | null;
}

/* ------------------------------------------------------------------ pure helpers (tested) */
/** The separate checkout lines: the K1.50 fee when opted in, and the coupon discount cancelling it when one is used. */
export function pickupSmsLines(optIn: boolean, feeNgwee: number, couponValid: boolean) {
  if (!optIn) return { optIn: false, feeNgwee: 0, discountNgwee: 0, netNgwee: 0 };
  const fee = Math.max(0, Math.round(feeNgwee));
  const discount = couponValid ? fee : 0;
  return { optIn: true, feeNgwee: fee, discountNgwee: discount, netNgwee: fee - discount };
}
/** Clock time in Zambia, e.g. "14:35". */
export const lusakaTime = (ms: number) => new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lusaka", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(ms));
export const lusakaDate = (ms: number) => new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lusaka", day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date(ms));
export const kwacha = (ngwee: number) => `K${(ngwee / 100).toFixed(2)}`;
/** Clock time / date in a country's own time zone (Zambia when none is known). */
export const localTime = (ms: number, tz?: string | null) => { try { return new Intl.DateTimeFormat("en-GB", { timeZone: tz || "Africa/Lusaka", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(ms)); } catch { return lusakaTime(ms); } };
export const localDate = (ms: number, tz?: string | null) => { try { return new Intl.DateTimeFormat("en-GB", { timeZone: tz || "Africa/Lusaka", day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date(ms)); } catch { return lusakaDate(ms); } };
/** The country of an order/parcel (Zambia when not recorded) and its time zone. */
async function tzOf(cc: unknown) {
  const code = String(cc ?? "ZM");
  if (code === "ZM") return "Africa/Lusaka";
  const { localContext } = await import("./country/local");
  return (await localContext(code).catch(() => null))?.timezone ?? "Africa/Lusaka";
}

/** Why this coupon can't be used now by this buyer (null = usable). */
export function couponProblem(c: Pick<SmsCoupon, "status" | "expiresAt" | "buyerUid" | "buyerMsisdn"> | null | undefined, who: { uid: string; msisdn?: string | null }, nowMs = Date.now()): string | null {
  if (!c) return "That coupon code doesn't exist. Check it and try again.";
  if (c.status === "REDEEMED") return "This coupon has already been used.";
  if (c.status === "EXPIRED" || nowMs >= c.expiresAt) return `This coupon expired on ${lusakaDate(c.expiresAt)}.`;
  const mine = (c.buyerUid && c.buyerUid === who.uid) || (!!who.msisdn && c.buyerMsisdn === who.msisdn);
  if (!mine) return "This coupon belongs to another account.";
  return null;
}
/** Status shown in the back office: an unredeemed coupon past its expiry reads EXPIRED even before the job marks it. */
export const couponDisplayStatus = (c: Pick<SmsCoupon, "status" | "expiresAt">, nowMs = Date.now()): CouponStatus =>
  c.status !== "REDEEMED" && nowMs >= c.expiresAt ? "EXPIRED" : c.status;
/** One reminder, inside the last 10 days, only for unredeemed live coupons. */
export const reminderDue = (c: Pick<SmsCoupon, "status" | "expiresAt" | "reminderAt">, nowMs = Date.now()) =>
  (c.status === "ISSUED" || c.status === "SENT") && c.reminderAt == null && nowMs < c.expiresAt && nowMs >= c.expiresAt - REMINDER_DAYS_BEFORE * DAY;
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O, 1/I
export function newCouponCode(rand: () => number = Math.random) { let s = ""; for (let i = 0; i < 6; i++) s += ALPHABET[Math.floor(rand() * ALPHABET.length)]; return `SMS-${s}`; }
export const normaliseCode = (v: unknown) => String(v ?? "").toUpperCase().replace(/[^A-Z0-9-]/g, "").slice(0, 16);

/* ------------------------------------------------------------------ coupon redemption (checkout / parcel) */
const couponRef = (code: string) => db.doc(`smsCoupons/${code}`);

/** Checks a coupon for the quote screen (no changes). */
export async function previewCoupon(code: string, who: { uid: string; msisdn?: string | null }) {
  const c = (await couponRef(code).get()).data() as SmsCoupon | undefined;
  return { problem: couponProblem(c, who), coupon: c ?? null };
}
/** Marks the coupon redeemed against this order/parcel inside the creating transaction (single use is guaranteed). */
export async function redeemCouponTx(tx: Transaction, code: string, who: { uid: string; msisdn?: string | null }, kind: Kind, refId: string) {
  const ref = couponRef(code);
  const c = (await tx.get(ref)).data() as SmsCoupon | undefined;
  const problem = couponProblem(c, who);
  if (problem) throw new HttpsError("failed-precondition", problem);
  tx.update(ref, { status: "REDEEMED", redeemedAt: Date.now(), redeemedKind: kind, redeemedRef: refId, prevStatus: c!.status });
  return c!;
}
/** An order that was never paid gives its coupon back. */
export async function releaseCoupon(code: string | null | undefined, refId: string) {
  if (!code) return;
  await db.runTransaction(async (tx) => {
    const ref = couponRef(code); const c = (await tx.get(ref)).data();
    if (c?.status === "REDEEMED" && c.redeemedRef === refId) tx.update(ref, { status: c.prevStatus ?? "SENT", redeemedAt: null, redeemedKind: null, redeemedRef: null });
  });
}

/* ------------------------------------------------------------------ pickup SMS */
export interface PickupSmsState { optIn: boolean; feeNgwee: number; discountNgwee: number; couponCode: string | null; status: "PENDING" | "SENDING" | "SENT" | "FAILED" | null; sentAt?: number | null; error?: string | null; etaText?: string | null }

/** Minutes until arrival: the order's own estimate first, then rider location → drop-off via the app's routing. */
async function etaMinutes(d: Record<string, any>, kind: Kind): Promise<number | null> {
  const existing = Number(d.navigation?.estimatedMinutes ?? (kind === "order" ? d.etaMinutes : d.etaMin));
  if (Number.isFinite(existing) && existing > 0) return existing;
  const drop = kind === "order" ? d.dropoffGeo : (d.dropoff && { lat: d.dropoff.lat, lng: d.dropoff.lng });
  let from = d.riderGeo && Number.isFinite(d.riderGeo.lat) ? { lat: d.riderGeo.lat, lng: d.riderGeo.lng } : null;
  if (!from && d.riderUid) { const l = (await db.doc(`riderLocations/${d.riderUid}`).get()).data(); if (l && Number.isFinite(l.lat)) from = { lat: l.lat, lng: l.lng }; }
  if (!from || !drop || !Number.isFinite(drop.lat)) return null;
  const r = await routeDistance(from, drop).catch(() => null);
  return r ? r.durationMin : null;
}

export interface PickupDeps { send: typeof sendTemplate; now: () => number }
const liveDeps: PickupDeps = { send: sendTemplate, now: () => Date.now() };

/**
 * Sends the opted-in pickup SMS once. The PENDING → SENDING claim happens in a transaction, so a retried pickup (or a
 * second call) finds it already claimed and sends nothing. A gateway failure is recorded for coupons, never thrown.
 */
export async function sendPickupSms(kind: Kind, id: string, deps: PickupDeps = liveDeps): Promise<"sent" | "failed" | "skipped"> {
  const docRef = db.doc(`${kind === "order" ? "orders" : "parcels"}/${id}`);
  const d = await db.runTransaction(async (tx) => {
    const x = (await tx.get(docRef)).data();
    if (!x?.pickupSms?.optIn || x.pickupSms.status !== "PENDING") return null;
    tx.update(docRef, { "pickupSms.status": "SENDING", "pickupSms.claimedAt": deps.now() });
    return x;
  });
  if (!d) return "skipped";
  try {
    const mins = await etaMinutes(d, kind).catch(() => null);
    const tz = await tzOf(d.countryCode).catch(() => "Africa/Lusaka");
    const etaText = mins != null ? localTime(deps.now() + mins * 60_000, tz) : "shortly";
    const to = kind === "order" ? d.buyerMsisdn : d.receiver?.msisdn;
    const r = kind === "order"
      ? await deps.send("ORDER_PICKED_UP", to, [d.sellerName || "the seller", d.riderFullName || d.riderName || "your rider", etaText], id)
      : await deps.send("PARCEL_PICKED_UP", to, [d.senderName || "the sender", d.riderFullName || d.riderName || "your rider", etaText], id);
    // Unconfirmed (a timeout): it has probably gone, so no failure and no coupon.
    if (r.ok || r.unconfirmed) { await docRef.update({ "pickupSms.status": "SENT", "pickupSms.sentAt": deps.now(), "pickupSms.etaText": etaText, "pickupSms.error": r.ok ? null : "not confirmed by the gateway" }); return "sent"; }
    await recordFailure(kind, id, d, to, r.error ?? "rejected by the SMS gateway", deps.now());
    await docRef.update({ "pickupSms.status": "FAILED", "pickupSms.error": r.error ?? "rejected", "pickupSms.etaText": etaText });
    return "failed";
  } catch (e) {
    logger.warn("pickup sms failed", kind, id, String(e));
    await recordFailure(kind, id, d, kind === "order" ? d.buyerMsisdn : d.receiver?.msisdn, String((e as Error)?.message ?? e).slice(0, 200), deps.now()).catch(() => undefined);
    await docRef.update({ "pickupSms.status": "FAILED", "pickupSms.error": "error" }).catch(() => undefined);
    return "failed";
  }
}

/** Charged-but-not-delivered SMS (Feature 3). Free (coupon) sends are logged on the order but not recorded here. */
async function recordFailure(kind: Kind, id: string, d: Record<string, any>, to: string | null | undefined, reason: string, nowMs: number) {
  const charged = Math.max(0, (d.pickupSms?.feeNgwee ?? 0) - (d.pickupSms?.discountNgwee ?? 0));
  if (charged <= 0) return;
  const payer = kind === "order" ? { uid: d.buyerUid, msisdn: d.buyerMsisdn, name: d.buyerName } : { uid: d.senderUid, msisdn: d.senderMsisdn, name: d.senderName };
  await db.doc(`smsFailures/${kind}_${id}`).set({ kind, refId: id, recipientMsisdn: to ?? null, payerUid: payer.uid ?? null, payerMsisdn: payer.msisdn ?? null,
    payerName: payer.name ?? "", chargedNgwee: charged, reason: String(reason).slice(0, 300), eventType: kind === "order" ? "ORDER_PICKED_UP" : "PARCEL_PICKED_UP",
    currency: String(d.currency ?? "ZMW"), countryCode: String(d.countryCode ?? "ZM"), at: nowMs, couponCode: null }, { merge: true });
}

/* ------------------------------------------------------------------ admin: coupons */
const ADMIN_ROLES = ["finance", "support"] as const;

/** Issue (once per failure) and text the coupon. Re-running for the same failure re-sends the existing coupon. */
export async function issueCoupon(failureId: string, adminEmail: string, deps: PickupDeps = liveDeps) {
  const fRef = db.doc(`smsFailures/${failureId}`);
  const coupon = await db.runTransaction(async (tx) => {
    const f = (await tx.get(fRef)).data();
    if (!f) throw new HttpsError("not-found", "Failed SMS not found.");
    if (f.couponCode) return (await tx.get(couponRef(f.couponCode))).data() as SmsCoupon;
    if (!f.payerMsisdn) throw new HttpsError("failed-precondition", "This buyer has no phone number to text the coupon to.");
    let code = newCouponCode();
    for (let i = 0; i < 5 && (await tx.get(couponRef(code))).exists; i++) code = newCouponCode();
    const now = deps.now();
    const c: SmsCoupon = { code, buyerUid: f.payerUid ?? null, buyerMsisdn: f.payerMsisdn, buyerName: f.payerName ?? "", amountNgwee: f.chargedNgwee, failureId,
      sourceKind: f.kind, sourceId: f.refId, status: "ISSUED", issuedAt: now, expiresAt: now + COUPON_DAYS * DAY, issuedBy: adminEmail,
      sentStatus: "NOT_SENT", sentAt: null, sendError: null, redeemedAt: null, redeemedKind: null, redeemedRef: null, reminderAt: null, reminderStatus: null,
      ...(f.currency && f.currency !== "ZMW" ? { currency: String(f.currency), countryCode: String(f.countryCode ?? "") } : {}) };
    tx.create(couponRef(code), c);
    tx.update(fRef, { couponCode: code, couponIssuedAt: now, couponIssuedBy: adminEmail });
    return c;
  });
  return sendCoupon(coupon.code, deps);
}
export async function sendCoupon(code: string, deps: PickupDeps = liveDeps) {
  const c = (await couponRef(code).get()).data() as SmsCoupon | undefined;
  if (!c) throw new HttpsError("not-found", "Coupon not found.");
  if (couponDisplayStatus(c, deps.now()) !== "ISSUED" && c.status !== "SENT") throw new HttpsError("failed-precondition", `This coupon is ${couponDisplayStatus(c, deps.now()).toLowerCase()}.`);
  const cur = (c as SmsCoupon & { currency?: string }).currency, cc = (c as SmsCoupon & { countryCode?: string }).countryCode;
  const amount = cur && cur !== "ZMW" ? (await import("./money")).moneyText(c.amountNgwee, cur) : kwacha(c.amountNgwee);
  const r = await deps.send("SMS_COUPON", c.buyerMsisdn, [c.code, amount, localDate(c.expiresAt, await tzOf(cc).catch(() => null))], c.code);
  await couponRef(code).update(r.ok ? { status: "SENT", sentStatus: "SENT", sentAt: deps.now(), sendError: null } : { sentStatus: "FAILED", sendError: r.error ?? "rejected" });
  return { code, sent: r.ok, error: r.ok ? null : r.error ?? "rejected", expiresAt: c.expiresAt };
}

export const admin_issueSmsCoupon = onCall(async (req) => {
  const a = requireAdmin(req, ...ADMIN_ROLES);
  const r = await issueCoupon(str(req.data?.failureId, "failure", 120), a.email);
  await db.collection("auditLogs").add({ actor: a.email, action: "sms_coupon.issue", target: `smsFailures/${req.data?.failureId}`, after: r, at: FieldValue.serverTimestamp() });
  return r;
});
export const admin_sendSmsCoupon = onCall(async (req) => {
  const a = requireAdmin(req, ...ADMIN_ROLES);
  const r = await sendCoupon(normaliseCode(req.data?.code));
  await db.collection("auditLogs").add({ actor: a.email, action: "sms_coupon.resend", target: `smsCoupons/${r.code}`, after: r, at: FieldValue.serverTimestamp() });
  return r;
});

/** Buyer checks a coupon code in checkout / parcel flow. */
export const coupon_check = onCall(async (req) => {
  const { uid } = requireUser(req);
  const me = (await db.doc(`users/${uid}`).get()).data() ?? {};
  const code = normaliseCode(req.data?.code);
  const { problem, coupon } = await previewCoupon(code, { uid, msisdn: me.msisdn });
  if (problem) throw new HttpsError("failed-precondition", problem);
  const cfg = await loadConfig();
  return { code, waivesNgwee: await (await import("./franchise/buyerFees")).notificationFeeNgwee("pickup_sms", cfg as any), expiresAt: coupon!.expiresAt };
});

/* ------------------------------------------------------------------ scheduled: expiry + one reminder */
export async function runCouponJob(deps: PickupDeps = liveDeps) {
  const now = deps.now();
  let reminded = 0, expired = 0;
  const live = await db.collection("smsCoupons").where("status", "in", ["ISSUED", "SENT"]).limit(500).get();
  for (const d of live.docs) {
    const c = d.data() as SmsCoupon;
    if (now >= c.expiresAt) { await d.ref.update({ status: "EXPIRED", expiredAt: now }); expired++; continue; }
    if (!reminderDue(c, now)) continue;
    // Claim first: the reminder goes once even if the job overlaps or re-runs.
    const claimed = await db.runTransaction(async (tx) => {
      const x = (await tx.get(d.ref)).data() as SmsCoupon | undefined;
      if (!x || !reminderDue(x, now)) return false;
      tx.update(d.ref, { reminderAt: now }); return true;
    });
    if (!claimed) continue;
    const r = await deps.send("SMS_COUPON_REMINDER", c.buyerMsisdn, [c.code, localDate(c.expiresAt, await tzOf((c as SmsCoupon & { countryCode?: string }).countryCode).catch(() => null))], c.code);
    await d.ref.update({ reminderStatus: r.ok ? "SENT" : "FAILED" });
    reminded++;
  }
  return { reminded, expired };
}
export const scheduled_smsCoupons = onSchedule({ schedule: "every day 09:00", timeZone: "Africa/Lusaka" }, async () => { await runCouponJob(); });
