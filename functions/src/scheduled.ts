import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { releaseCoupon } from "./pickupSms";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { onDocumentWritten } from "firebase-functions/v2/firestore";
import { DB_ID, LIPILA_API_KEY, db, loadConfig, SMS_SECRETS } from "./config";
import { broadcastConfigChange } from "./admin";
import { agentCommission } from "./domain";
import { broadcast, disburse, refund, retryPayout } from "./escrow";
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
    if (round < 3 || o.get("packedAt")) await broadcast(o.id, Math.min(round, 2)).catch(() => undefined);
  }
});

/** Minutes a broadcasting order waits for a rider before the buyer is refunded (longer once the seller has packed it). */
export function broadcastWaitMin(o: { packedAt?: unknown }, cfg: { broadcastTimeoutMin: number; packedBroadcastTimeoutMin?: number }) {
  return o.packedAt ? Math.max(cfg.broadcastTimeoutMin, cfg.packedBroadcastTimeoutMin ?? 30) : cfg.broadcastTimeoutMin;
}

/** No rider within the wait → full refund, no fees retained; operations get an alert with the dispatch counts. */
export const scheduled_broadcastTimeout = onSchedule({ schedule: "every 1 minutes", secrets: [...SMS_SECRETS, LIPILA_API_KEY] }, async () => {
  const cfg = await loadConfig();
  const cutoff = Timestamp.fromMillis(Date.now() - cfg.broadcastTimeoutMin * 60_000);
  const stale = await db.collection("orders").where("state", "==", "BROADCASTING").where("broadcastAt", "<", cutoff).limit(50).get();
  for (const o of stale.docs) {
    const at = (o.get("broadcastAt") as Timestamp | undefined)?.toMillis() ?? 0;
    if (Date.now() - at < broadcastWaitMin(o.data(), cfg) * 60_000) continue;
    await db.collection("opsAlerts").add({ type: "NO_RIDER_REFUND", kind: "order", orderId: o.id, notified: (o.get("notifiedRiders") ?? []).length,
      dispatchDiag: o.get("dispatchDiag") ?? null, at: Timestamp.now() });
    await refund(o.id, "No rider was available");
  }
});

/** Paid seller orders not yet packed: remind the seller, then alert operations. Nothing is refunded automatically. */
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
      await notify(o.sellerUid, "Order waiting to be packed", `Order ${d.id} is paid. Tap Confirm & pack so a rider is sent to collect it.`, "NEW_ORDER", `selo://seller/orders/${d.id}`);
      await d.ref.update({ packReminderAt: Timestamp.now() });
    } else if (age >= cfg.packAlertMin * 60_000 && !o.packAlertAt) {
      await db.collection("opsAlerts").add({ type: "ORDER_NOT_PACKED", kind: "order", orderId: d.id, sellerUid: o.sellerUid, at: Timestamp.now() });
      await d.ref.update({ packAlertAt: Timestamp.now() });
    }
  }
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

/** Agent commissions settle daily at midnight Lusaka time, net of the platform cut. */
export const scheduled_agentSettlement = onSchedule({ schedule: "0 0 * * *", timeZone: "Africa/Lusaka", secrets: [...SMS_SECRETS, LIPILA_API_KEY] }, async () => {
  const cfg = await loadConfig();
  const since = Timestamp.fromMillis(Date.now() - 86_400_000);
  const orders = await db.collection("orders").where("state", "==", "DELIVERED").where("deliveredAt", ">=", since).get();
  const byAgent = new Map<string, number>();
  for (const o of orders.docs) {
    const agent = o.get("agentUid"); if (!agent || o.get("agentSettled")) continue;
    const link = await db.collection("agentLinks").where("agentUid", "==", agent).where("sellerUid", "==", o.get("sellerUid")).limit(1).get();
    const rate = link.docs[0]?.get("commissionPct") ?? 10;
    byAgent.set(agent, (byAgent.get(agent) ?? 0) + agentCommission(o.get("goodsNgwee"), rate, cfg).net);
    await o.ref.update({ agentSettled: true });
  }
  const date = new Date().toISOString().slice(0, 10);
  for (const [agent, net] of byAgent) {
    const u = (await db.doc(`users/${agent}`).get()).data();
    if (u?.payoutWallet && net > 0) await disburse(`SELO-AGC-${agent.slice(0, 8)}-${date}`, "agent_commission", agent, net, u.payoutWallet);
  }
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
export const scheduled_cancelUnpaid = onSchedule({ schedule: "every 10 minutes" }, async () => {
  const cfg = await loadConfig();
  const cutoff = Timestamp.fromMillis(Date.now() - (cfg.unpaidOrderCancelMin ?? 30) * 60_000);
  const stale = await db.collection("orders").where("state", "==", "INITIATED").where("createdAt", "<", cutoff).limit(200).get();
  for (const o of stale.docs) {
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
