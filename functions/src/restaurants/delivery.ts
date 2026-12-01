/**
 * Restaurant Phase 7 — delivery with the existing SeloNaChipa rider network (no parallel courier system).
 *  - Timed dispatch: riders are called so they arrive about when the food is ready (readyBy − lead time), not at
 *    acceptance; "ready" dispatches at once if that hasn't happened yet.
 *  - Delivery board: ready / awaiting rider / rider assigned / approaching / collected / delivered / failed, with
 *    rider distance from the branch.
 *  - Restaurant actions (delivery.manage): call a rider now, offer to more riders, replace an assigned rider who
 *    hasn't collected (audited; the rider is told and won't be offered the order again).
 */
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { onCall } from "../activity";
import { db, loadConfig, SMS_SECRETS } from "../config";
import { canTransition } from "../domain";
import { notify, str } from "../util";
import { isOrgRole } from "./model";
import { requireMember } from "./orgs";

export type DeliveryStage = "collection" | "preparing" | "awaiting_rider" | "rider_assigned" | "rider_approaching" | "ready_for_rider" | "collected" | "delivered" | "failed" | "cancelled";
export const STAGE_LABEL: Record<DeliveryStage, string> = {
  collection: "Customer collects", preparing: "Preparing", awaiting_rider: "Awaiting rider", rider_assigned: "Rider assigned", rider_approaching: "Rider approaching",
  ready_for_rider: "Ready — rider at the branch", collected: "Collected by rider", delivered: "Delivered", failed: "Delivery failed", cancelled: "Cancelled",
};

/** Distance in metres between two points. */
export function metres(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const R = 6_371_000, r = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(h)));
}

/** The stage a restaurant sees for an order. Pure, unit-tested. */
export function deliveryStage(o: { fulfilment?: string; state: string; kitchen?: { status?: string } }, riderMetres: number | null): DeliveryStage {
  if (o.fulfilment === "collection") return "collection";
  const k = o.kitchen?.status;
  if (["REFUNDED", "CANCELLED"].includes(o.state) || k === "rejected" || k === "cancelled") return "cancelled";
  if (["DELIVERY_FAILED"].includes(o.state)) return "failed";
  if (["DELIVERED", "COMPLETED", "PAYOUT_PENDING_RETRY"].includes(o.state)) return "delivered";
  if (["PICKED_UP", "IN_TRANSIT", "AWAITING_DELIVERY_CODE"].includes(o.state)) return "collected";
  if (o.state === "RIDER_ASSIGNED") return riderMetres != null && riderMetres <= 150 ? "ready_for_rider" : riderMetres != null && riderMetres <= 1500 ? "rider_approaching" : "rider_assigned";
  if (o.state === "BROADCASTING" || k === "ready") return "awaiting_rider";
  return "preparing";
}

/** When to call a rider for an accepted delivery order (ms since epoch). Pure. */
export function dispatchAt(readyByMs: number, nowMs: number, leadMin: number) { return Math.max(nowMs, readyByMs - leadMin * 60_000); }

/** Moves an accepted delivery order to rider dispatch and offers it (used by the scheduler, "ready" and "call a rider now"). */
export async function dispatchNow(orderId: string) {
  const ref = db.doc(`orders/${orderId}`);
  const moved = await db.runTransaction(async (tx) => {
    const o = (await tx.get(ref)).data();
    if (!o || o.fulfilment === "collection" || o.state !== "ESCROW_LOCKED" || !["accepted", "preparing", "ready"].includes(o.kitchen?.status)) return false;
    if (!canTransition("ESCROW_LOCKED", "BROADCASTING")) return false;
    tx.update(ref, { state: "BROADCASTING", "timeline.BROADCASTING": FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
      "kitchen.dispatchedAt": FieldValue.serverTimestamp(), "kitchen.dispatchAt": null });
    return true;
  });
  if (moved) { const { broadcast } = await import("../escrow"); await broadcast(orderId); }
  return moved;
}

export async function riderLeadMinutes() { return Number(((await loadConfig()) as any).restaurantRiderLeadMinutes ?? 12); }

/** Active delivery orders with their stage and rider distance (branch roles: their branches). */
export const merchant_deliveryBoard = onCall(async (req) => {
  const { orgId, m } = await requireMember(req, req.data?.orgId, "orders.view");
  const since = Timestamp.fromMillis(Date.now() - 18 * 3_600_000);
  const snap = await db.collection("orders").where("orgId", "==", orgId).where("createdAt", ">=", since).orderBy("createdAt", "desc").limit(300).get();
  const docs = snap.docs.filter((d) => d.get("fulfilment") !== "collection" && (isOrgRole(m.role) || (m.branchIds ?? []).includes(d.get("branchId")))
    && (!req.data?.branchId || d.get("branchId") === req.data.branchId));
  const riders = [...new Set(docs.map((d) => d.get("riderUid")).filter(Boolean))] as string[];
  const pres = riders.length ? await db.getAll(...riders.map((r) => db.doc(`riderPresence/${r}`))) : [];
  const geo = new Map(pres.map((p) => [p.id, p.get("geo") as { lat: number; lng: number } | undefined]));
  const branches = new Map((await db.collection(`orgs/${orgId}/branches`).get()).docs.map((b) => [b.id, b.data()]));
  return { orders: docs.map((d) => {
    const o = d.data(), b = branches.get(o.branchId), g = o.riderUid ? geo.get(o.riderUid) : undefined;
    const dist = g && b?.lat ? metres(g, { lat: b.lat, lng: b.lng }) : null;
    const stage = deliveryStage(o as any, ["RIDER_ASSIGNED"].includes(o.state) ? dist : null);
    return { orderId: d.id, ref: d.id.slice(-6).toUpperCase(), branchName: o.branchName ?? null, stage, stageLabel: STAGE_LABEL[stage], kitchenStatus: o.kitchen?.status ?? null,
      state: o.state, rider: o.riderUid ? { name: o.riderName ?? "Rider", metres: dist } : null, dropoff: o.dropoff ?? null, distanceKm: o.distanceKm ?? null,
      readyBy: o.kitchen?.readyBy?.toMillis?.() ?? null, readyAt: o.kitchen?.readyAt?.toMillis?.() ?? null, dispatchAt: o.kitchen?.dispatchAt?.toMillis?.() ?? null,
      assignedAt: o.assignedAt?.toMillis?.() ?? null, pickedUpAt: o.timeline?.PICKED_UP?.toMillis?.() ?? null, deliveredAt: o.deliveredAt?.toMillis?.() ?? null,
      proof: o.verification?.method ?? null, failedReason: o.failureReason ?? null };
  }) };
});

/** Call a rider now / offer to more riders / replace an assigned rider who hasn't collected yet. */
export const merchant_requestRider = onCall({ secrets: [...SMS_SECRETS] }, async (req) => {
  const orderId = str(req.data?.orderId, "order", 40);
  const action = String(req.data?.action ?? "");
  const pre = (await db.doc(`orders/${orderId}`).get()).data();
  const { uid, orgId } = await requireMember(req, req.data?.orgId, "delivery.manage", pre?.branchId ?? null);
  if (!pre || pre.orgId !== orgId) throw new HttpsError("not-found", "Order not found.");
  if (pre.fulfilment === "collection") throw new HttpsError("failed-precondition", "This is a collection order.");
  let result: Record<string, unknown>;
  if (action === "dispatch_now") {
    if (pre.state !== "ESCROW_LOCKED") throw new HttpsError("failed-precondition", pre.state === "BROADCASTING" ? "Riders are already being offered this order." : "A rider is already on this order.");
    if (!(await dispatchNow(orderId))) throw new HttpsError("failed-precondition", "Accept the order first.");
    result = { status: "BROADCASTING" };
  } else if (action === "widen") {
    if (pre.state !== "BROADCASTING") throw new HttpsError("failed-precondition", "This order isn't waiting for a rider.");
    const round = Number(pre.dispatchRound ?? 0) + 1;
    await db.doc(`orders/${orderId}`).update({ dispatchRound: round });
    const { broadcast } = await import("../escrow"); await broadcast(orderId, round);
    result = { status: "BROADCASTING", round };
  } else if (action === "reassign") {
    const reason = String(req.data?.reason ?? "").trim().slice(0, 120);
    if (reason.length < 3) throw new HttpsError("invalid-argument", "Say why the rider is being replaced.");
    const old = await db.runTransaction(async (tx) => {
      const ref = db.doc(`orders/${orderId}`), o = (await tx.get(ref)).data()!;
      if (o.state !== "RIDER_ASSIGNED") throw new HttpsError("failed-precondition", o.state === "BROADCASTING" ? "No rider is assigned yet." : "The rider has already collected the order.");
      const assigned = o.assignedAt?.toMillis?.() ?? 0;
      if (Date.now() - assigned < 10 * 60_000) throw new HttpsError("failed-precondition", "Give the rider at least 10 minutes after accepting before replacing them.");
      tx.update(ref, { state: "BROADCASTING", riderUid: null, riderName: null, assignedAt: null, declinedBy: FieldValue.arrayUnion(o.riderUid), dispatchRound: 1,
        "timeline.BROADCASTING": FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(), riderReplaced: { at: Timestamp.now(), rider: o.riderUid, reason } });
      tx.set(db.doc(`riderPresence/${o.riderUid}`), { activeCount: FieldValue.increment(-1) }, { merge: true });
      return o.riderUid as string;
    });
    await notify(old, "Order reassigned", `The restaurant gave order ${orderId.slice(-6).toUpperCase()} to another rider (${reason}).`, "ORDER_REASSIGNED").catch(() => undefined);
    const { broadcast } = await import("../escrow"); await broadcast(orderId, 1);
    result = { status: "BROADCASTING", replaced: true };
  } else throw new HttpsError("invalid-argument", "Unknown action.");
  await db.collection("orgAudit").add({ orgId, actorUid: uid, action: `delivery.${action}`, before: { state: pre.state, riderUid: pre.riderUid ?? null },
    after: { orderId, ...result, ...(action === "reassign" ? { reason: req.data?.reason } : {}) }, at: FieldValue.serverTimestamp() });
  return result;
});
