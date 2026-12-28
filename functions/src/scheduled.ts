import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { releaseCoupon } from "./pickupSms";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { onDocumentWritten } from "firebase-functions/v2/firestore";
import { DB_ID, LIPILA_API_KEY, db, loadConfig, SMS_SECRETS } from "./config";
import { broadcastConfigChange } from "./admin";
import { autoCancelUnconfirmed, broadcast, PACKED_ROUND, refund, retryPayout } from "./escrow";
import { isSellerConfirmed } from "./order-lifecycle";
import { notify } from "./util";

/**
 * Smart dispatch: if nobody in the current wave accepts within a minute, the order goes to the next, wider wave. Packed
 * orders keep getting a wave every minute (riders who come online or move close are offered it) until the timeout.
 */
export const scheduled_dispatchWaves = onSchedule({ schedule: "every 1 minutes" }, async () => {
  const cutoff = Timestamp.fromMillis(Date.now() - 60_000);
  const waiting = await db.collection("orders").where("state", "==", "BROADCASTING").where("waveAt", "<", cutoff).limit(100).get();
  for (const o of waiting.docs) {
    const round = o.get("dispatchRound") ?? 1;
    // Packed orders: every wave goes to every eligible rider in the area, so riders who just came online are offered it.
    if (o.get("packedAt")) await broadcast(o.id, PACKED_ROUND).catch(() => undefined);
    else if (round < 3) await broadcast(o.id, Math.min(round, 2)).catch(() => undefined);
  }
});

/** Minutes a broadcasting order waits for a rider before the buyer is refunded (longer once the seller has packed it). */
export function broadcastWaitMin(o: { packedAt?: unknown }, cfg: { broadcastTimeoutMin: number; packedBroadcastTimeoutMin?: number }) {
  return o.packedAt ? Math.max(cfg.broadcastTimeoutMin, cfg.packedBroadcastTimeoutMin ?? 30) : cfg.broadcastTimeoutMin;
}

/**
 * No rider within the wait. Orders the seller has NOT confirmed (no packing step: broadcastOnPack off) are refunded in
 * full as before. Orders the seller confirmed are never auto-cancelled: they stay open to riders (re-offered every
 * minute, and listed for riders who come online) and operations get one alert to arrange a rider.
 */
export const scheduled_broadcastTimeout = onSchedule({ schedule: "every 1 minutes", secrets: [...SMS_SECRETS, LIPILA_API_KEY] }, async () => {
  const cfg = await loadConfig();
  const cutoff = Timestamp.fromMillis(Date.now() - cfg.broadcastTimeoutMin * 60_000);
  const stale = await db.collection("orders").where("state", "==", "BROADCASTING").where("broadcastAt", "<", cutoff).limit(50).get();
  for (const o of stale.docs) {
    const at = (o.get("broadcastAt") as Timestamp | undefined)?.toMillis() ?? 0;
    if (Date.now() - at < broadcastWaitMin(o.data(), cfg) * 60_000) continue;
    if (isSellerConfirmed({ packedAt: o.get("packedAt"), sellerConfirmedAt: o.get("sellerConfirmedAt") })) {
      if (!o.get("noRiderAlertAt")) {
        await db.collection("opsAlerts").add({ type: "NO_RIDER_PACKED", kind: "order", orderId: o.id, notified: (o.get("notifiedRiders") ?? []).length,
          dispatchDiag: o.get("dispatchDiag") ?? null, at: Timestamp.now() });
        await o.ref.update({ noRiderAlertAt: Timestamp.now() });
      }
      continue;
    }
    await db.collection("opsAlerts").add({ type: "NO_RIDER_REFUND", kind: "order", orderId: o.id, notified: (o.get("notifiedRiders") ?? []).length,
      dispatchDiag: o.get("dispatchDiag") ?? null, at: Timestamp.now() });
    await refund(o.id, "No rider was available");
  }
});

/** Paid seller orders not yet packed: remind the seller, then alert operations (the refund itself is scheduled_unconfirmedCancel). */
export const scheduled_packReminders = onSchedule({ schedule: "every 5 minutes" }, async () => {
  const cfg = await loadConfig();
  const now = Date.now();
  const due = await db.collection("orders").where("awaitingPack", "==", true)
    .where("awaitingPackSince", "<", Timestamp.fromMillis(now - cfg.packReminderMin * 60_000)).limit(100).get();
  for (const d of due.docs) {
    const o = d.data();
    if (o.state !== "ESCROW_LOCKED") { await d.ref.update({ awaitingPack: false }); continue; }
    const age = now - (o.awaitingPackSince as Timestamp).toMillis();
    if (!o.packReminderAt) {
      await notify(o.sellerUid, "Order waiting to be packed", `Order ${d.id} is paid. Tap Confirm & pack so a rider is sent to collect it. Unconfirmed orders are cancelled and refunded ${cfg.unconfirmedCancelMin ?? 60} minutes after they're placed.`, "NEW_ORDER", `selo://seller/orders/${d.id}`);
      await d.ref.update({ packReminderAt: Timestamp.now() });
    } else if (age >= cfg.packAlertMin * 60_000 && !o.packAlertAt) {
      await db.collection("opsAlerts").add({ type: "ORDER_NOT_PACKED", kind: "order", orderId: d.id, sellerUid: o.sellerUid, at: Timestamp.now() });
      await d.ref.update({ packAlertAt: Timestamp.now() });
    }
  }
});

/**
 * 60-minute rule: a paid marketplace order the seller hasn't confirmed within unconfirmedCancelMin of placement
 * (createdAt) is cancelled and the buyer refunded in full. One query per minute; each order is re-checked inside the
 * refund transaction, so an order confirmed in the meantime is skipped and a second run never refunds twice.
 */
export const scheduled_unconfirmedCancel = onSchedule({ schedule: "every 1 minutes", secrets: [...SMS_SECRETS, LIPILA_API_KEY] }, async () => {
  const cfg = await loadConfig();
  const cancelMin = cfg.unconfirmedCancelMin ?? 60;
  const now = Date.now();
  const due = await db.collection("orders").where("state", "==", "ESCROW_LOCKED").where("createdAt", "<=", Timestamp.fromMillis(now - cancelMin * 60_000)).limit(500).get();
  for (const d of due.docs) if (d.get("fulfilment") !== "handover") await autoCancelUnconfirmed(d.id, now, cancelMin).catch((e) => console.error("auto-cancel", d.id, String(e)));
});

/**
 * Parcels v2 §9.5: nobody is paid without a verified delivery code. Orders stuck in transit are flagged to operations
 * instead of auto-confirmed (the old 48 h auto-release is gone).
 */
export const scheduled_autoConfirm = onSchedule({ schedule: "every 15 minutes" }, async () => {
  const cfg = await loadConfig();
  for (const coll of ["orders", "parcels"]) {
    const f = coll === "orders" ? "state" : "status";
    for (const st of ["IN_TRANSIT", "AWAITING_DELIVERY_CODE"]) {
      const docs = await db.collection(coll).where(f, "==", st).limit(200).get();
      for (const o of docs.docs) {
        const since = (o.get(`timeline.${st}`) as Timestamp | undefined)?.toMillis() ?? o.get("updatedAt")?.toMillis?.() ?? Date.now();
        if ((Date.now() - since) / 3_600_000 >= Math.min(cfg.autoConfirmHours, 6) && !o.get("stuckFlagged")) {
          await o.ref.update({ stuckFlagged: true });
          await db.collection("opsAlerts").add({ type: "DELIVERY_STUCK", kind: coll === "orders" ? "order" : "parcel", orderId: o.id, status: st, at: Timestamp.now() });
        }
      }
    }
  }
});

export const scheduled_payoutRetry = onSchedule({ schedule: "every 5 minutes", secrets: [...SMS_SECRETS, LIPILA_API_KEY] }, async () => {
  const due = await db.collection("payouts").where("status", "==", "FAILED_RETRY").where("nextAttemptAt", "<=", Timestamp.now()).limit(50).get();
  for (const p of due.docs) await retryPayout(p.id);
});

/**
 * Agent commissions (agency/engine.ts) are earned per sale, inside the seller's settlement, and credited to the agent's
 * commission ledger; agents withdraw like everyone else. This job no longer pays anyone directly: it re-checks every
 * commission that can still move (missed triggers, commissions waiting for seller funds). Name kept so deploys don't delete it.
 */
export const scheduled_agentSettlement = onSchedule({ schedule: "every 30 minutes", timeZone: "Africa/Lusaka" }, async () => {
  const r = await (await import("./agency/engine")).sweep();
  if (r.changed) console.log("agency sweep", r);
});

/** Resets rider "today" counters and rolls the 7-day Social Fund chart at 00:05 Lusaka. */
export const scheduled_dailyReset = onSchedule({ schedule: "5 0 * * *", timeZone: "Africa/Lusaka" }, async () => {
  const wallets = await db.collection("riderWallets").get();
  for (const w of wallets.docs) {
    const week = [...((w.get("weekFund") as number[]) ?? [0, 0, 0, 0, 0, 0, 0]).slice(1), 0];
    await w.ref.update({ todayNetNgwee: 0, todayDeliveries: 0, weekFund: week });
  }
  const sellers = await db.collection("sellerStats").get();
  for (const s of sellers.docs) await s.ref.update({ todayNgwee: 0 });
});

/** Back office → app sync: wake background devices whenever platform config changes. */
export const onConfigUpdate = onDocumentWritten({ document: "platformConfig/default", database: DB_ID }, async (e) => {
  const v = e.data?.after?.get("version");
  if (typeof v === "number") await broadcastConfigChange(v);
});

/** Zone deactivated in the back office → notify riders who had it active. */
export const onZoneUpdate = onDocumentWritten({ document: "zones/{zoneId}", database: DB_ID }, async (e) => {
  const before = e.data?.before?.data(), after = e.data?.after?.data();
  // Any zone change reaches every instance's cached zone index within 30 s (writes from the seed and callables bump it too).
  if (!after || ["name", "centroid", "centre", "radiusM", "radiusKm", "isActive", "boundaryGeojson", "cityId"].some((k) => JSON.stringify(before?.[k]) !== JSON.stringify(after?.[k])))
    await db.doc("geoMeta/state").set({ version: FieldValue.increment(1) }, { merge: true });
  if (!before?.isActive || after?.isActive !== false) return;
  const riders = await db.collection("riderZones").where("activeZoneIds", "array-contains", e.params.zoneId).get();
  for (const r of riders.docs) await notify(r.id, "Zone Update", `${after.name} has been deactivated. Review your active zones.`, "ZONE_DEACTIVATED", "selo://rider/zones");
});

/** Content edits made directly in the back office are audited server-side too. */
export const onContentWrite = onDocumentWritten({ document: "contentBlocks/{id}", database: DB_ID }, async (e) => {
  await db.collection("auditLogs").add({ actorUid: e.data?.after?.get("updatedBy") ?? null, action: "content.write", target: `contentBlocks/${e.params.id}`,
    before: e.data?.before?.data() ?? null, after: e.data?.after?.data() ?? null, at: Timestamp.now() });
});

/** v6.2: orders whose payment never completed are closed after unpaidOrderCancelMin (default 30 min). */
export const scheduled_cancelUnpaid = onSchedule({ schedule: "every 10 minutes", secrets: [...SMS_SECRETS, LIPILA_API_KEY], timeoutSeconds: 300 }, async () => {
  const PO = await import("./payments/orderPlan");
  await PO.orderPlanTick().catch((e) => console.error("part payments", String(e)));
  const cfg = await loadConfig();
  const cutoff = Timestamp.fromMillis(Date.now() - (cfg.unpaidOrderCancelMin ?? 30) * 60_000);
  const stale = await db.collection("orders").where("state", "==", "INITIATED").where("createdAt", "<", cutoff).limit(500).get();
  for (const o of stale.docs) {
    if (o.get("payPlan")) { // paid in parts: only closed here if nothing was ever paid and no payment is being approved
      if (!(o.get("payPlan.receivedMinor") > 0)) await PO.closePlan(o.id, { by: "system", code: "NOT_PAID", reason: "The payment wasn't completed.",
        only: (c) => !(c.payPlan.receivedMinor > 0) && !(c.payPlan.pending && Date.now() - c.payPlan.pending.atMs < 10 * 60_000) }).catch((e) => console.error("close unpaid", o.id, String(e)));
      continue;
    }
    await o.ref.update({ state: "CANCELLED", "timeline.CANCELLED": Timestamp.now(), cancelReason: "Payment not completed", paymentStatus: o.get("paymentStatus") === "PAID" ? "PAID" : "FAILED" });
    await releaseCoupon(o.get("pickupSms.couponCode"), o.id); // an unpaid order gives its SMS coupon back
    await notify(o.get("buyerUid"), "Order closed", `Order ${o.id} was closed because the payment wasn't completed. Nothing was charged.`, "ORDER_CANCELLED");
  }
});

/** v6.2: Boosts and Feed Stories end on time; unpaid promotions are dropped after a day. */
export const scheduled_endPromotions = onSchedule({ schedule: "every 15 minutes" }, async () => {
  const now = Timestamp.now();
  const ended = await db.collection("promotions").where("status", "==", "ACTIVE").where("endsAt", "<=", now).limit(300).get();
  for (const p of ended.docs) {
    await p.ref.update({ status: "ENDED", endedAt: now });
    await db.doc(`listings/${p.get("listingId")}`).set({ [p.get("type") === "story" ? "storyPromoId" : "boostPromoId"]: null }, { merge: true });
    const s = p.get("stats") ?? {};
    await notify(p.get("sellerUid"), p.get("type") === "story" ? "Feed Story ended" : "Boost ended",
      `${p.get("listingTitle")}: reached ${s.impressions ?? 0} buyers, ${s.clicks ?? 0} opened it, ${s.enquiries ?? 0} enquiries.`, "PROMO_ENDED");
  }
  const stale = await db.collection("promotions").where("status", "in", ["PENDING_PAYMENT", "PAYMENT_FAILED"])
    .where("createdAt", "<", Timestamp.fromMillis(Date.now() - 86_400_000)).limit(300).get();
  for (const p of stale.docs) await p.ref.update({ status: "EXPIRED" });
});

/**
 * Safety net for the order state machine: every order state change is checked against TRANSITIONS. A write that moves an
 * order backwards (e.g. BROADCASTING → ESCROW_LOCKED, or out of a confirmed state) is logged to opsAlerts and the
 * order's stateAudit, so an invalid regression can never happen silently.
 */
export const orders_stateGuard = onDocumentWritten({ document: "orders/{id}", database: DB_ID }, async (e) => {
  const before = e.data?.before?.data(), after = e.data?.after?.data();
  if (!before || !after || before.state === after.state) return;
  const { isRegression } = await import("./order-lifecycle");
  if (!isRegression(before.state, after.state)) return;
  console.error("invalid order transition", e.params.id, before.state, "→", after.state);
  await db.collection("opsAlerts").add({ type: "INVALID_ORDER_TRANSITION", kind: "order", orderId: e.params.id, from: before.state, to: after.state,
    confirmed: Boolean(before.packedAt || before.sellerConfirmedAt), at: Timestamp.now() });
  await e.data!.after!.ref.update({ stateAudit: FieldValue.arrayUnion({ from: before.state, to: after.state, at: Timestamp.now(), flagged: "invalid_transition" }) });
});
