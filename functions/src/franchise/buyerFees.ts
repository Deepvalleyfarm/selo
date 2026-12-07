/**
 * Franchise Phase 4b — buyer fee protection (spec §4.4), enforced on the server.
 *
 * Buyers pay only: (1) the product/service price, (2) delivery where applicable, (3) a notification fee that a Super
 * Admin explicitly configured and that is disclosed before it's incurred. Never a subscription, membership, marketplace
 * access or franchise fee.
 *   - assertNoBuyerAccessFee: every buyer billing endpoint (order/parcel quote and create) refuses requests that try to add
 *     such a fee, whatever the client sends.
 *   - BUYER_FEE_CONFIG_KEYS: admin_updateConfig refuses buyer-side platform/processing percentages above 0.
 *   - notificationFees/{service}: the notification fee table (fee, free flag, purpose, disclosure, country, currency).
 *   - notificationCharges/{service}_{eventId}: one row per billable notification event; created inside the order/parcel
 *     transaction with tx.create, so the same event can never be charged twice.
 */
import { FieldValue, type Transaction } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { onCall } from "../activity";
import { db } from "../config";
import { audit } from "../util";
import { requireScopedAdmin } from "./scope";

/** Request fields that would add a buyer access/subscription/membership/franchise charge. */
const FORBIDDEN = /(subscription|membership|access_?fee|accessfee|franchise|platform_?access|joining_?fee|registration_?fee)/i;

export function forbiddenBuyerFields(data: unknown, path = "", depth = 0): string[] {
  if (!data || typeof data !== "object" || depth > 3) return [];
  const out: string[] = [];
  for (const [k, v] of Object.entries(data as Record<string, unknown>)) {
    const p = path ? `${path}.${k}` : k;
    if (FORBIDDEN.test(k)) out.push(p);
    if (v && typeof v === "object") out.push(...forbiddenBuyerFields(v, p, depth + 1));
  }
  return out;
}

export function assertNoBuyerAccessFee(data: unknown) {
  const bad = forbiddenBuyerFields(data);
  if (bad.length) throw new HttpsError("invalid-argument", `Buyers are never charged a subscription, membership, access or franchise fee (${bad.slice(0, 3).join(", ")}).`);
}

/** Config percentages that would charge buyers a platform fee on top of price + delivery. */
export const BUYER_FEE_CONFIG_KEYS = ["buyerServiceFeePct", "paymentProcessingPct"] as const;
export function buyerConfigProblem(key: string, value: number): string | null {
  return (BUYER_FEE_CONFIG_KEYS as readonly string[]).includes(key) && value > 0
    ? `${key} must stay 0: buyers pay only the price, delivery and disclosed notification fees.` : null;
}

/** Allowed lines on a buyer's bill. Anything else on an order/parcel total is a bug. */
export const BUYER_CHARGE_CODES = ["goods", "delivery", "notification:pickup_sms"] as const;

/* ------------------------------------------------------------------ notification fees */

export type NotificationFee = { service: string; label: string; purpose: string; feeNgwee: number; free: boolean; currency: string; countryCode: string; disclosure: string };
const SERVICES: Record<string, { label: string; purpose: string }> = {
  pickup_sms: { label: "Pickup SMS notification", purpose: "A text message when the rider collects your order or parcel, with the rider's name and arrival time." },
};
let cache: { at: number; fees: Map<string, NotificationFee> } | null = null;
export const _clearNotificationFeeCache = () => { cache = null; };

async function loadFees() {
  if (cache && Date.now() - cache.at < 60_000) return cache.fees;
  const s = await db.collection("notificationFees").get();
  cache = { at: Date.now(), fees: new Map(s.docs.map((d) => [d.id, d.data() as NotificationFee])) };
  return cache.fees;
}

/** The fee for one notification service: the table when configured (0 when free), else the existing platform setting. */
export async function notificationFeeNgwee(service: string, cfg: Record<string, any>): Promise<number> {
  const f = (await loadFees()).get(service);
  if (f) return f.free ? 0 : Math.max(0, Math.round(f.feeNgwee));
  return service === "pickup_sms" ? Math.max(0, Math.round(Number(cfg.pickupSmsFeeNgwee ?? 150))) : 0;
}

/** Record one billable notification event inside the caller's transaction. A second charge for the same event fails. */
export function recordNotificationChargeInTx(tx: Transaction, service: string, eventId: string, x: { payerUid: string; feeNgwee: number; discountNgwee: number; kind: "order" | "parcel" }) {
  tx.create(db.doc(`notificationCharges/${service}_${eventId}`), { service, eventId, ...x, netNgwee: x.feeNgwee - x.discountNgwee, currency: "ZMW",
    reference: `${x.kind}:${eventId}`, createdAt: FieldValue.serverTimestamp() });
}

export const admin_notificationFees = onCall(async (req) => {
  await requireScopedAdmin(req, "finance", "operations", "analyst");
  const fees = await loadFees();
  return { services: Object.entries(SERVICES).map(([id, s]) => ({ service: id, ...s, configured: fees.get(id) ?? null })) };
});

export const admin_notificationFee_save = onCall(async (req) => {
  const a = await requireScopedAdmin(req, "super_admin" as any);
  const service = String(req.data?.service ?? "");
  if (!SERVICES[service]) throw new HttpsError("invalid-argument", "Unknown notification service.");
  const free = req.data?.free === true;
  const feeNgwee = free ? 0 : Math.round(Number(req.data?.feeNgwee));
  if (!(feeNgwee >= 0 && feeNgwee <= 10_000)) throw new HttpsError("invalid-argument", "Fee must be between K0 and K100.");
  const disclosure = String(req.data?.disclosure ?? "").trim().slice(0, 300);
  if (!free && feeNgwee > 0 && disclosure.length < 10) throw new HttpsError("invalid-argument", "A charged notification needs the disclosure text buyers see before they opt in.");
  const ref = db.doc(`notificationFees/${service}`);
  const before = (await ref.get()).data() ?? null;
  const doc: NotificationFee = { service, label: SERVICES[service].label, purpose: SERVICES[service].purpose, feeNgwee, free, currency: "ZMW", countryCode: "ZM", disclosure };
  await ref.set({ ...doc, updatedBy: a.email, updatedAt: FieldValue.serverTimestamp() });
  cache = null;
  await audit(a, "notification_fee.save", `notificationFees/${service}`, before, doc, req.rawRequest?.ip);
  return { ok: true };
});
