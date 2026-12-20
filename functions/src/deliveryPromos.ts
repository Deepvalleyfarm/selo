/**
 * Fixed delivery-fee promotion codes (see deliveryPromo-rules.ts): checked at checkout and on order creation (never
 * trusting a price from the app), counted inside the order's transaction, and reported for reconciliation.
 *
 *   deliveryPromos/{CODE}                       the promotion (no expiry; Super Admin switches it on/off)
 *   deliveryPromos/{CODE}/redemptions/{orderId} one per order that used it
 *   deliveryPromos/{CODE}/buyers/{uid}          uses per buyer (for the optional per-buyer limit)
 *   deliveryPromoFailures/{id}                  codes that couldn't be applied, and why
 */
import { FieldValue, type Transaction } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { onCall } from "./activity";
import { db } from "./config";
import { cleanPromo, normalisePromoCode, promoProblem, reconcile, SELOTEST1, type DeliveryPromo } from "./deliveryPromo-rules";
import { audit, requireAdmin } from "./util";

const promoRef = (code: string) => db.doc(`deliveryPromos/${code}`);

export interface PromoContext { uid: string; currency: string; countryCode: string; collection: boolean }

async function logFailure(code: string, uid: string, stage: "quote" | "order", reason: string, orderId?: string) {
  await db.collection("deliveryPromoFailures").add({ code, uid, stage, reason, orderId: orderId ?? null, at: FieldValue.serverTimestamp() }).catch(() => undefined);
}

/** Checkout preview: the promotion if it can be used on this order, else why not (logged). */
export async function previewDeliveryPromo(raw: unknown, c: PromoContext): Promise<{ promo: DeliveryPromo | null; problem: string | null; code: string | null }> {
  const code = normalisePromoCode(raw);
  if (!code) { if (String(raw ?? "").trim()) await logFailure(String(raw).slice(0, 30), c.uid, "quote", "bad format"); return { promo: null, problem: String(raw ?? "").trim() ? "That promotion code isn't valid." : null, code: null }; }
  const [p, b] = await Promise.all([promoRef(code).get(), promoRef(code).collection("buyers").doc(c.uid).get()]);
  const promo = p.exists ? (p.data() as DeliveryPromo) : undefined;
  const problem = promoProblem(promo, { ...c, buyerUses: Number(b.get("uses") ?? 0) });
  if (problem) await logFailure(code, c.uid, "quote", problem);
  return { promo: problem ? null : promo!, problem, code };
}

/**
 * Inside order_create's transaction: checks the code again on fresh data and counts the use. Throws a readable error
 * when it can't be used, so the order isn't created with a price the buyer didn't see.
 */
export async function redeemDeliveryPromoTx(tx: Transaction, code: string, c: PromoContext, orderId: string, normalDeliveryNgwee: number): Promise<DeliveryPromo> {
  const ref = promoRef(code), bref = ref.collection("buyers").doc(c.uid);
  const [p, b] = await Promise.all([tx.get(ref), tx.get(bref)]);
  const promo = p.exists ? (p.data() as DeliveryPromo) : undefined;
  const problem = promoProblem(promo, { ...c, buyerUses: Number(b.get("uses") ?? 0) });
  if (problem) throw new HttpsError("failed-precondition", `${problem} The normal delivery fee applies; review your order before paying.`);
  tx.update(ref, { redemptions: FieldValue.increment(1), lastRedeemedAt: FieldValue.serverTimestamp() });
  tx.set(bref, { uses: FieldValue.increment(1), lastOrderId: orderId, at: FieldValue.serverTimestamp() }, { merge: true });
  tx.set(ref.collection("redemptions").doc(orderId), { orderId, buyerUid: c.uid, deliveryNgwee: promo!.customerDeliveryNgwee, riderCreditNgwee: promo!.riderCreditNgwee,
    normalDeliveryNgwee, currency: promo!.currency, at: FieldValue.serverTimestamp() });
  return promo!;
}

export const failDeliveryPromo = logFailure;

/* ------------------------------------------------------------------ back office */

/** Promotions with their numbers (Super Admin and finance can view). */
export const admin_deliveryPromos = onCall(async (req) => {
  requireAdmin(req, "super_admin", "finance");
  const [promos, fails] = await Promise.all([db.collection("deliveryPromos").limit(100).get(), db.collection("deliveryPromoFailures").orderBy("at", "desc").limit(100).get()]);
  return { promos: promos.docs.map((d) => ({ ...d.data(), updatedAt: d.get("updatedAt")?.toMillis?.() ?? null, lastRedeemedAt: d.get("lastRedeemedAt")?.toMillis?.() ?? null })),
    failures: fails.docs.map((d) => ({ id: d.id, ...d.data(), at: d.get("at")?.toMillis?.() ?? null })), preset: SELOTEST1 };
});

/** Create or edit (Super Admin only, audited). There is no expiry; switching it off is the only way it stops. */
export const admin_deliveryPromo_save = onCall(async (req) => {
  const a = requireAdmin(req, "super_admin");
  const raw = (req.data ?? {}) as Record<string, any>;
  const code = normalisePromoCode(raw.code);
  if (!code) throw new HttpsError("invalid-argument", "Use 4–20 letters or digits for the code.");
  const ref = promoRef(code);
  const out = await db.runTransaction(async (tx) => {
    const cur = (await tx.get(ref)).data() as DeliveryPromo | undefined;
    let next;
    try { next = cleanPromo(raw.preset === "SELOTEST1" && !cur ? { ...SELOTEST1 } : raw, cur); } catch (e) { throw new HttpsError("invalid-argument", (e as Error).message); }
    tx.set(ref, { ...next, redemptions: cur?.redemptions ?? 0, updatedAt: FieldValue.serverTimestamp(), updatedBy: a.email, ...(cur ? {} : { createdAt: FieldValue.serverTimestamp(), createdBy: a.email }) }, { merge: true });
    return { before: cur ?? null, after: next };
  });
  await audit(a, out.before ? (out.before.active !== out.after.active ? (out.after.active ? "deliveryPromo.activate" : "deliveryPromo.deactivate") : "deliveryPromo.update") : "deliveryPromo.create",
    `deliveryPromos/${code}`, out.before, out.after, req.rawRequest?.ip);
  return { promo: out.after };
});

/**
 * Usage and reconciliation for one code: each order, its state, the delivery the buyer paid, the rider credit in the
 * escrow ledger and whether they match. Also returned as CSV for export.
 */
export const admin_deliveryPromo_report = onCall(async (req) => {
  requireAdmin(req, "super_admin", "finance");
  const code = normalisePromoCode(req.data?.code);
  if (!code) throw new HttpsError("invalid-argument", "Choose a promotion.");
  const reds = await promoRef(code).collection("redemptions").orderBy("at", "desc").limit(500).get();
  const rows = await Promise.all(reds.docs.map(async (r) => {
    const id = r.id;
    const [o, led] = await Promise.all([db.doc(`orders/${id}`).get(), db.collection("escrow_ledger").where("orderId", "==", id).get()]);
    const d = o.data() ?? {};
    const credit = led.docs.filter((e) => e.get("leg") === "rider_earnings" && e.get("type") === "RELEASED");
    const credited = credit.reduce((s, e) => s + Number(e.get("amountNgwee") ?? 0), 0);
    const paid = ["INITIATED", "CANCELLED"].includes(d.state) ? 0 : Number(d.deliveryNgwee ?? 0);
    const delivered = ["DELIVERED", "COMPLETED", "PAYOUT_PENDING_RETRY"].includes(d.state);
    return { orderId: id, state: d.state ?? "MISSING", buyerUid: d.buyerUid ?? r.get("buyerUid"), riderUid: d.riderUid ?? null, paymentRef: d.lipilaCollectionRef ?? null,
      normalDeliveryNgwee: r.get("normalDeliveryNgwee"), distanceKm: d.distanceKm ?? null, riderCredits: credit.length, ledgerEntryIds: credit.map((e) => e.id),
      at: r.get("at")?.toMillis?.() ?? null, ...reconcile(paid, credited, delivered) };
  }));
  const sum = (k: "deliveryPaidNgwee" | "riderCreditedNgwee") => rows.reduce((s, x) => s + x[k], 0);
  const csv = ["orderId,state,distanceKm,normalDeliveryNgwee,deliveryPaidNgwee,riderCreditedNgwee,differenceNgwee,status,riderUid,paymentRef,ledgerEntryIds",
    ...rows.map((x) => [x.orderId, x.state, x.distanceKm ?? "", x.normalDeliveryNgwee ?? "", x.deliveryPaidNgwee, x.riderCreditedNgwee, x.differenceNgwee, x.status, x.riderUid ?? "", x.paymentRef ?? "", x.ledgerEntryIds.join(" ")].join(","))].join("\n");
  return { code, rows, totals: { orders: rows.length, delivered: rows.filter((x) => x.status !== "OPEN").length, deliveryPaidNgwee: sum("deliveryPaidNgwee"), riderCreditedNgwee: sum("riderCreditedNgwee"),
    mismatches: rows.filter((x) => x.status === "MISMATCH" || x.riderCredits > 1).length }, csv };
});
