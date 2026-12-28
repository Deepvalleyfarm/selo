/**
 * Restaurant orders (Phases 3–4). Restaurant orders stay in the existing `orders` collection and escrow ledger;
 * this module adds, beside the payment/delivery `state`:
 *   order.kitchen      the kitchen track (awaiting_acceptance → accepted → preparing → ready → collected | handed_over)
 *   kitchenTickets/{id} a money-free projection for the order board and kitchen display (written only here)
 *   collection orders  released to the restaurant at the counter with the buyer's 4-digit pickup code
 * A paid restaurant order waits for acceptance before a rider is called; unaccepted orders escalate, then refund.
 */
import { createHash, randomInt } from "node:crypto";
import { FieldValue, Timestamp, type DocumentData, type Transaction } from "firebase-admin/firestore";
import { logger } from "firebase-functions/v2";
import { onDocumentWritten } from "firebase-functions/v2/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { onCall } from "../activity";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { DB_ID, LIPILA_API_KEY, db, loadConfig, SMS_SECRETS } from "../config";
import { canTransition, split } from "../domain";
import { creditSellerInTx, releaseGuard, writeLedger } from "../ledger";
import { sellerCutInTx, sellerFeeMode } from "../payouts/withdrawalFees";
import { sellerCut } from "../deliveryConfirmation";
import { releaseBuyerFees, releaseJournal } from "../payments/orderPlan";
import { sendTemplate } from "../sms";
import { notify, requireUser, str } from "../util";
import {
  chooseBranch, cleanMenuFields, dashboard, kitchenCan, lusaka, priceModifiers, readyProblem, RE_PICKUP, unavailableReason,
  type Branch, type DashOrder, type KitchenStatus, type MenuFields, type Picks, type TicketItem,
} from "./kitchen";
import { can, contractOn, isOrgRole, type Membership } from "./model";
import { requireMember } from "./orgs";

const orderRef = (id: string) => db.doc(`orders/${id}`);
const ticketRef = (id: string) => db.doc(`kitchenTickets/${id}`);
const hashCode = (orderId: string, code: string) => createHash("sha256").update(`pickup:${orderId}:${code}`).digest("hex");
const minutes = (n: number) => n * 60_000;
const DEFAULT_STATION = "Kitchen";
const PICKUP_MAX_TRIES = 5;

async function orgSettings() {
  const c = await loadConfig() as Record<string, any>;
  return { acceptMin: Number(c.restaurantAcceptMinutes ?? 5), autoCancelMin: Number(c.restaurantAutoCancelMinutes ?? 10), prepMin: Number(c.restaurantPrepMinutes ?? 20) };
}

function branchOf(id: string, d: DocumentData): Branch & { stations: string[]; prepMinutes?: number } {
  return { id, name: d.name ?? "", status: d.status ?? "active", serviceModes: d.serviceModes ?? [], hours: d.hours ?? {}, lat: d.lat ?? null, lng: d.lng ?? null,
    stations: Array.isArray(d.stations) && d.stations.length ? d.stations : [DEFAULT_STATION], prepMinutes: d.prepMinutes };
}

/* ================================================================ checkout (called by order_quote / order_create) */

export interface RestaurantCheckout {
  orgId: string; brandId: string | null; branchId: string; branchName: string; branchGeo: { lat: number; lng: number } | null;
  mode: "delivery" | "collection"; extras: number[]; modLabels: string[][]; picks: Picks[]; stations: string[]; restaurantName: string;
  /** The contract in force today (Phase 5); null only for a restaurant approved without one (not possible since Phase 2). */
  contract: import("./finance-rules").ContractTerms | null;
}

/**
 * For a seller that runs an ACTIVE restaurant organisation: validates availability and modifiers per item, prices the
 * modifiers on the server and routes the order to a branch. Returns null for every other seller (no change to them).
 */
export async function restaurantCheckout(sellerUid: string, listings: FirebaseFirestore.DocumentSnapshot[], items: { listingId: string; qty: number; mods?: Picks }[],
  o: { mode?: unknown; branchId?: unknown; point?: { lat: number; lng: number } | null; at?: number }): Promise<RestaurantCheckout | null> {
  const orgs = await db.collection("orgs").where("legacySellerUid", "==", sellerUid).where("status", "==", "active").limit(1).get();
  // Only menu items go through the kitchen. A seller who also runs a restaurant keeps the normal marketplace flow
  // (Confirm & pack, then riders) for everything else they sell: produce, groceries, farm inputs…
  if (orgs.empty || (orgs.docs[0].get("kind") && orgs.docs[0].get("kind") !== "restaurant") || !listings.every(isMenuListing)) {
    if (items.some((i) => i.mods && Object.keys(i.mods).length)) throw new HttpsError("failed-precondition", "This seller doesn't offer options.");
    if (o.mode === "collection") throw new HttpsError("failed-precondition", "This seller only delivers.");
    return null;
  }
  const org = orgs.docs[0], at = o.at ?? Date.now();
  const mode = o.mode === "collection" ? "collection" : "delivery";
  const branchDocs = (await db.collection(`orgs/${org.id}/branches`).get()).docs.map((d) => branchOf(d.id, d.data()));
  const fields = listings.map((l) => l.get("restaurant") as MenuFields | undefined);
  // Today's paid quantity per item with a daily limit.
  const sold: Record<string, number> = {};
  if (fields.some((f) => f?.dailyLimit != null)) {
    const start = Timestamp.fromMillis(Date.parse(`${lusaka(at).date}T00:00:00+02:00`));
    const today = await db.collection("orders").where("orgId", "==", org.id).where("createdAt", ">=", start).get();
    for (const d of today.docs) if (!["INITIATED", "CANCELLED", "REFUNDED"].includes(d.get("state")))
      for (const line of (d.get("items") ?? []) as { listingId: string; qty: number }[]) sold[line.listingId] = (sold[line.listingId] ?? 0) + line.qty;
  }
  const reasonAt = (branchId: string) => items.map((it, k) => unavailableReason(fields[k], branchId, at, sold[it.listingId] ?? 0, it.qty));
  const picked = chooseBranch(branchDocs, { at, mode, point: o.point ?? null, requested: typeof o.branchId === "string" ? o.branchId : null,
    canMake: (b) => reasonAt(b).every((r) => r === null) });
  if (!picked.branch) {
    const first = branchDocs.find((b) => b.status === "active");
    const why = first ? reasonAt(first.id).map((r, k) => (r ? `${listings[k].get("title")}: ${r}` : null)).find(Boolean) : null;
    throw new HttpsError("failed-precondition", why ? `${why}.` : picked.reason);
  }
  const branch = picked.branch as ReturnType<typeof branchOf>;
  const extras: number[] = [], modLabels: string[][] = [], picks: Picks[] = [], stations: string[] = [];
  for (const [k, it] of items.entries()) {
    const r = priceModifiers(fields[k]?.modifierGroups ?? [], it.mods ?? {}, String(listings[k].get("currency") ?? "ZMW"));
    if (!r.ok) throw new HttpsError("invalid-argument", `${listings[k].get("title")}: ${r.error}`);
    // A branch price set by head office replaces the listing price at that branch (the difference rides with the options).
    const branchPrice = fields[k]?.branchPriceNgwee?.[branch.id];
    const priceDiff = branchPrice ? branchPrice - Number(listings[k].get("priceNgwee") ?? 0) : 0;
    extras.push(r.extraNgwee + priceDiff); modLabels.push(r.labels); picks.push(r.picks);
    const st = fields[k]?.station;
    stations.push(st && branch.stations.includes(st) ? st : branch.stations[0]);
  }
  const contracts = (await db.collection(`orgs/${org.id}/contracts`).get()).docs.map((d) => d.data() as import("./finance-rules").ContractTerms);
  const contract = contractOn(contracts, lusaka(at).date);
  return { contract, orgId: org.id, brandId: null, branchId: branch.id, branchName: branch.name, branchGeo: branch.lat != null && branch.lng != null ? { lat: branch.lat, lng: branch.lng } : null,
    mode, extras, modLabels, picks, stations, restaurantName: org.get("name") ?? "" };
}

/** A restaurant menu item: set up in the restaurant menu, or listed as Fast food. */
export const isMenuListing = (l: { get(k: string): unknown }) => Boolean(l.get("restaurant")) || l.get("category") === "Fast food";

/** The new pickup code for a collection order: the buyer keeps the code, the order keeps only its hash. */
export function newPickupCode(orderId: string) {
  const code = String(randomInt(0, 10_000)).padStart(4, "0");
  return { code, hash: hashCode(orderId, code) };
}

/** order.kitchen at creation. */
export const initialKitchen = (r: RestaurantCheckout, pickupHash: string | null) => ({
  status: "awaiting_payment" as KitchenStatus, items: r.stations.map((station) => ({ station, done: false })), packed: false,
  acceptBy: null, readyBy: null, pickupHash, pickupAttempts: 0, escalatedAt: null,
});

/* ================================================================ payment confirmed (called from escrow) */

/** A paid restaurant order waits for the restaurant; delivery riders are only called once it's accepted. */
export async function kitchenOnPaid(orderId: string) {
  const s = await orgSettings();
  const o = (await orderRef(orderId).get()).data();
  if (!o?.orgId) return;
  await orderRef(orderId).update({ "kitchen.status": "awaiting_acceptance", "kitchen.paidAt": FieldValue.serverTimestamp(),
    "kitchen.acceptBy": Timestamp.fromMillis(Date.now() + minutes(s.acceptMin)), updatedAt: FieldValue.serverTimestamp() });
  await notifyStaff(o.orgId, o.branchId, "orders.process", "New order", `${orderId}: ${(o.items ?? []).map((i: any) => `${i.qty} × ${i.title}`).join(", ")}`, "KITCHEN_NEW");
}

async function staffFor(orgId: string, branchId: string | null, perm: Parameters<typeof can>[1]) {
  const ms = await db.collection("orgMembers").where("orgId", "==", orgId).where("status", "==", "active").get();
  return ms.docs.map((d) => d.data() as Membership & { msisdn?: string }).filter((m) => can(m, perm, branchId ?? undefined));
}
async function notifyStaff(orgId: string, branchId: string | null, perm: Parameters<typeof can>[1], title: string, body: string, type: string) {
  const people = await staffFor(orgId, branchId, perm);
  await Promise.all(people.map((m) => notify(m.uid, title, body, type, `selonachipa://restaurant/orders`).catch(() => undefined)));
}

/* ================================================================ kitchen actions (portal and KDS) */

type Action = "accept" | "reject" | "preparing" | "item" | "packed" | "ready" | "collected";
const PERM: Record<Action, Parameters<typeof can>[1]> = { accept: "orders.process", reject: "orders.process", preparing: "kitchen.update", item: "kitchen.update",
  packed: "kitchen.update", ready: "kitchen.update", collected: "orders.process" };

function moveState(tx: Transaction, id: string, from: string, to: string, extra: Record<string, unknown> = {}) {
  if (!canTransition(from as any, to as any)) throw new HttpsError("failed-precondition", `Order can't move from ${from} to ${to}.`);
  tx.update(orderRef(id), { state: to, [`timeline.${to}`]: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(), ...extra });
}

export const merchant_order = onCall({ secrets: [...SMS_SECRETS, LIPILA_API_KEY] }, async (req) => {
  const action = String(req.data?.action ?? "") as Action;
  if (!(action in PERM)) throw new HttpsError("invalid-argument", "Unknown action.");
  const orderId = str(req.data?.orderId, "order", 40);
  const pre = (await orderRef(orderId).get()).data();
  const { uid, orgId } = await requireMember(req, req.data?.orgId, PERM[action], pre?.branchId ?? null);
  if (!pre || pre.orgId !== orgId) throw new HttpsError("not-found", "Order not found.");
  const s = await orgSettings();
  const after: { notify?: () => Promise<unknown> } = {};

  const result = await db.runTransaction(async (tx) => {
    const o = (await tx.get(orderRef(orderId))).data()!;
    const k = o.kitchen ?? {};
    const status = k.status as KitchenStatus;
    const to = (t: KitchenStatus) => { if (!kitchenCan(status, t)) throw new HttpsError("failed-precondition", `This order is ${status.replace("_", " ")}.`); };
    const base = { "kitchen.updatedBy": uid, updatedAt: FieldValue.serverTimestamp() };
    switch (action) {
      case "accept": {
        to("accepted");
        const branch = (await tx.get(db.doc(`orgs/${orgId}/branches/${o.branchId}`))).data() ?? {};
        const prep = Number(branch.prepMinutes ?? s.prepMin);
        // Delivery: call a rider so they arrive about when the food is ready (readyBy − lead time), not before.
        const { dispatchAt, riderLeadMinutes } = await import("./delivery");
        const readyByMs = Date.now() + minutes(prep);
        const callAt = o.fulfilment !== "collection" ? dispatchAt(readyByMs, Date.now(), await riderLeadMinutes()) : null;
        tx.update(orderRef(orderId), { ...base, "kitchen.status": "accepted", "kitchen.acceptedAt": FieldValue.serverTimestamp(), "kitchen.acceptedBy": uid,
          "kitchen.readyBy": Timestamp.fromMillis(readyByMs), "kitchen.dispatchAt": callAt ? Timestamp.fromMillis(callAt) : null });
        after.notify = async () => {
          if (callAt && callAt <= Date.now() + 30_000) { const { dispatchNow } = await import("./delivery"); await dispatchNow(orderId); }
          await notify(o.buyerUid, "Order accepted", `${o.sellerName} is preparing your order (about ${prep} min).`, "KITCHEN_ACCEPTED", `selo://orders/${orderId}`);
        };
        return { status: "accepted" };
      }
      case "reject": {
        const reason = String(req.data?.reason ?? "").trim().slice(0, 120);
        if (reason.length < 3) throw new HttpsError("invalid-argument", "Give a reason for rejecting this order.");
        to("rejected");
        tx.update(orderRef(orderId), { ...base, "kitchen.status": "rejected", "kitchen.rejectReason": reason, "kitchen.rejectedAt": FieldValue.serverTimestamp() });
        after.notify = async () => {
          const { refund } = await import("../escrow");
          await refund(orderId, `${o.sellerName} couldn't take your order: ${reason}`);
          await sendTemplate("ORDER_RESTAURANT_REJECTED", o.buyerMsisdn, [o.sellerName ?? "The restaurant", reason], orderId);
        };
        return { status: "rejected" };
      }
      case "preparing": to("preparing"); tx.update(orderRef(orderId), { ...base, "kitchen.status": "preparing", "kitchen.preparingAt": FieldValue.serverTimestamp() }); return { status: "preparing" };
      case "item": {
        if (!["accepted", "preparing"].includes(status)) throw new HttpsError("failed-precondition", `This order is ${status.replace("_", " ")}.`);
        const idx = Number(req.data?.idx);
        const items = [...(k.items ?? [])];
        if (!Number.isInteger(idx) || !items[idx]) throw new HttpsError("invalid-argument", "Unknown item.");
        items[idx] = { ...items[idx], done: req.data?.done !== false };
        tx.update(orderRef(orderId), { ...base, "kitchen.items": items, ...(status === "accepted" ? { "kitchen.status": "preparing", "kitchen.preparingAt": FieldValue.serverTimestamp() } : {}) });
        return { status: status === "accepted" ? "preparing" : status };
      }
      case "packed": {
        if (!["accepted", "preparing"].includes(status)) throw new HttpsError("failed-precondition", `This order is ${status.replace("_", " ")}.`);
        tx.update(orderRef(orderId), { ...base, "kitchen.packed": req.data?.packed !== false });
        return { status };
      }
      case "ready": {
        to("ready");
        const problem = readyProblem((k.items ?? []).map((it: any, i: number) => ({ idx: i, title: "", qty: 1, mods: [], station: it.station, done: it.done })), k.packed === true);
        if (problem) throw new HttpsError("failed-precondition", problem);
        tx.update(orderRef(orderId), { ...base, "kitchen.status": "ready", "kitchen.readyAt": FieldValue.serverTimestamp() });
        after.notify = async () => {
          if (o.fulfilment === "collection") {
            const code = (await orderRef(orderId).collection("buyerOnly").doc("pickup").get()).get("code");
            await notify(o.buyerUid, "Ready for collection", `Your order is ready at ${o.branchName}. Show your pickup code at the counter.`, "KITCHEN_READY", `selo://orders/${orderId}`);
            if (code) await sendTemplate("ORDER_READY_FOR_COLLECTION", o.buyerMsisdn, [o.sellerName ?? "the restaurant", o.branchName ?? "the counter", code], orderId);
          } else if (o.riderUid) await notify(o.riderUid, "Order ready", `${orderId} is packed and ready at ${o.branchName}.`, "KITCHEN_READY");
          else { const { dispatchNow } = await import("./delivery"); await dispatchNow(orderId); } // food ready before the planned call: call now
        };
        return { status: "ready" };
      }
      case "collected": {
        if (o.fulfilment !== "collection") throw new HttpsError("failed-precondition", "Delivery orders are handed to the rider, who confirms with the customer's code.");
        to("collected");
        if ((k.pickupAttempts ?? 0) >= PICKUP_MAX_TRIES) throw new HttpsError("resource-exhausted", "Too many wrong codes. Ask a manager to check the customer's order in the app.");
        const code = String(req.data?.code ?? "").trim();
        if (!RE_PICKUP.test(code) || hashCode(orderId, code) !== k.pickupHash) {
          tx.update(orderRef(orderId), { "kitchen.pickupAttempts": FieldValue.increment(1) });
          return { status, wrongCode: true, triesLeft: PICKUP_MAX_TRIES - (k.pickupAttempts ?? 0) - 1 };
        }
        const release = await releaseCollectionInTx(tx, orderId, o, uid);
        tx.update(orderRef(orderId), { "kitchen.status": "collected", "kitchen.collectedAt": FieldValue.serverTimestamp(), "kitchen.collectedBy": uid });
        after.notify = async () => {
          if (release) await notify(o.sellerUid, "Payment released", `Order ${orderId} was collected. ${(await import("../money")).moneyText(release, o.currency ?? "ZMW")} is now in your Selo Ledger.`, "PAYOUT");
          await notify(o.buyerUid, "Order collected", `Enjoy your meal from ${o.sellerName}! Tap to rate it.`, "COLLECTED", `selo://orders/${orderId}`);
        };
        return { status: "collected" };
      }
    }
  });
  if (!(result as any).wrongCode) await db.collection("orgAudit").add({ orgId, actorUid: uid, action: `order.${action}`, before: { status: pre.kitchen?.status ?? null },
    after: { orderId, ...result, ...(action === "reject" ? { reason: req.data?.reason } : {}), ...(action === "item" ? { idx: req.data?.idx, done: req.data?.done !== false } : {}) }, at: FieldValue.serverTimestamp() });
  if (after.notify) await after.notify().catch((e) => logger.warn("kitchen follow-up", orderId, String(e)));
  if ((result as any).wrongCode) throw new HttpsError("permission-denied", `That pickup code is wrong. ${(result as any).triesLeft} tries left.`);
  return result;
});

/**
 * Collection at the counter: the seller's proceeds and the platform's flat fee are released exactly as a verified
 * delivery would release them (same split, same dispute-hold policy), with no rider leg. Returns the amount to pay out now.
 */
async function releaseCollectionInTx(tx: Transaction, orderId: string, o: DocumentData, by: string): Promise<number> {
  const cfg = await loadConfig();
  const feeMode = await sellerFeeMode();
  const guard = await tx.get(releaseGuard("order", orderId));
  if (guard.exists) throw new HttpsError("already-exists", "This order was already released.");
  const s = split(o.goodsNgwee, 0, o.feeSnapshot);
  const hold = Number((cfg as any).sellerDisputeHoldHours ?? 0);
  // Withdrawal mode: the contract commission is not taken now; it accrues and is collected when the restaurant withdraws.
  if (feeMode === "SALE") writeLedger(tx, { kind: "order", orderId, type: "RELEASED", leg: "platform_fee", party: "platform", amountNgwee: s.platformFeeNgwee, note: "seller flat fee · collection", by });
  let now = 0;
  let back = 0;
  if (feeMode === "SALE") tx.set(db.doc(`platformRevenue/rev_release_order_${orderId}`), { source: "order_collection_fees", kind: "order", orderId, amountNgwee: s.platformFeeNgwee,
    breakdown: { seller_platform_fee: s.platformFeeNgwee }, override: false, at: FieldValue.serverTimestamp() });
  else if (hold <= 0) back = sellerCutInTx(tx, feeMode, sellerCut(orderId, { ...o, branchId: o.branchId ?? "counter" }, s.sellerNetNgwee, s.platformFeeNgwee));
  if (hold <= 0) now = s.sellerNetNgwee + back;
  // Paid in parts: the double-entry record closes here, as it does at the door for delivered orders (payments/orderPlan.ts).
  if (o.payPlan) {
    releaseBuyerFees(tx, orderId, o, by);
    releaseJournal(tx, orderId, o, feeMode === "SALE" ? { sellerMinor: s.sellerNetNgwee, sellerFeeMinor: s.platformFeeNgwee } : { sellerMinor: s.sellerNetNgwee + s.platformFeeNgwee, sellerFeeMinor: 0 });
  }
  tx.create(releaseGuard("order", orderId), { kind: "order", orderId, riderUid: null, collection: true, by, override: false, at: FieldValue.serverTimestamp() });
  moveState(tx, orderId, o.state, "DELIVERED", { deliveredAt: FieldValue.serverTimestamp(), escrowStatus: "RELEASED", riderPayoutStatus: "NONE",
    ...(hold > 0 ? { sellerPayoutStatus: "HELD_DISPUTE_WINDOW", sellerFeeMode: feeMode } : {}), ...(hold > 0 ? { sellerReleaseAt: Timestamp.fromMillis(Date.now() + hold * 3_600_000) } : {}),
    verification: { method: "pickup_code", by }, completeAfter: Timestamp.fromMillis(Date.now() + Number((cfg as any).disputeWindowHours ?? 24) * 3_600_000) });
  if (hold <= 0) creditSellerInTx(tx, orderId, o, now, { note: "collected at counter", by, platformFeeNgwee: feeMode === "SALE" ? s.platformFeeNgwee : 0, commissionDeferredNgwee: back });
  return now;
}

/* ================================================================ kitchen ticket projection */

/** Keeps the money-free kitchen ticket in step with the order, and follows the rider hand-over and refunds. */
export const onRestaurantOrder = onDocumentWritten({ document: "orders/{id}", database: DB_ID, secrets: [...SMS_SECRETS] }, async (e) => {
  const o = e.data?.after.data();
  const id = e.params.id;
  if (!o?.orgId) return;
  // Integration events (outbox, deterministic ids) and restaurant notifications for this change, decided in one place.
  const { orderChanges } = await import("./order-events");
  const changes = orderChanges(id, e.data?.before?.data?.(), o);
  if (changes.length) {
    const { emitIntegrationEvents } = await import("./integrations");
    const { orgNotify } = await import("./notifications");
    const createdMs = o.createdAt?.toMillis?.() ?? Date.now();
    for (const c of changes) {
      if (c.event) await emitIntegrationEvents(o.orgId, c.event, id, { ...o, createdMs }, c.key).catch((err) => logger.error("integration emit", id, String(err)));
      if (c.notify) await orgNotify(o.orgId, o.branchId ?? null, c.notify.type, c.notify.title, c.notify.body, "#orders", `${id}_${c.key}`).catch((err) => logger.error("org notify", id, String(err)));
    }
  }
  const k = o.kitchen ?? {};
  // Rider picked the food up → handed over; the order was refunded/cancelled elsewhere → cancelled.
  if (["PICKED_UP", "IN_TRANSIT"].includes(o.state) && ["ready", "preparing", "accepted"].includes(k.status)) {
    await orderRef(id).update({ "kitchen.status": "handed_over", "kitchen.handedOverAt": FieldValue.serverTimestamp() }); return;
  }
  if (["REFUNDED", "CANCELLED"].includes(o.state) && !["rejected", "cancelled", "collected", "handed_over"].includes(k.status)) {
    await orderRef(id).update({ "kitchen.status": "cancelled", "kitchen.cancelReason": o.refundReason ?? "Cancelled" }); return;
  }
  const ms = (t: any) => (t?.toMillis ? t.toMillis() : null);
  const items: TicketItem[] = (o.items ?? []).map((it: any, i: number) => ({ idx: i, title: it.title, qty: it.qty, mods: it.mods ?? [],
    station: k.items?.[i]?.station ?? DEFAULT_STATION, done: k.items?.[i]?.done === true }));
  await ticketRef(id).set({
    orgId: o.orgId, branchId: o.branchId ?? null, branchName: o.branchName ?? "", orderId: id, ref: id.slice(-6), mode: o.fulfilment ?? "delivery",
    status: k.status ?? "awaiting_payment", items, packed: k.packed === true, instructions: o.instructions ?? null,
    customer: String(o.buyerName ?? "").split(" ")[0] || "Customer",
    placedAt: ms(o.createdAt), paidAt: ms(k.paidAt), acceptBy: ms(k.acceptBy), acceptedAt: ms(k.acceptedAt), readyBy: ms(k.readyBy), readyAt: ms(k.readyAt),
    rider: o.riderUid ? { name: o.riderName ?? "Rider", state: o.state } : null, deliveryState: o.state,
    rejectReason: k.rejectReason ?? null, cancelReason: k.cancelReason ?? null, escalated: !!k.escalatedAt,
    updatedAt: FieldValue.serverTimestamp(),
  });
});

/* ================================================================ escalation */

/** Every minute: remind on orders not accepted in time, then cancel and refund the ones left too long. */
export const scheduled_kitchenEscalation = onSchedule({ schedule: "every 1 minutes", secrets: [...SMS_SECRETS, LIPILA_API_KEY], timeoutSeconds: 120 }, async () => {
  const s = await orgSettings();
  // Timed rider dispatch: accepted delivery orders whose call time has come.
  const due = await db.collection("orders").where("kitchen.dispatchAt", "<=", Timestamp.now()).limit(100).get();
  const { dispatchNow } = await import("./delivery");
  for (const d of due.docs) await dispatchNow(d.id).catch((e) => logger.error("timed dispatch", d.id, String(e)));
  // Ready but still no rider after 10 minutes: tell dispatch (once).
  const waiting = await db.collection("orders").where("kitchen.status", "==", "ready").where("state", "==", "BROADCASTING").limit(100).get();
  const { orgNotify } = await import("./notifications");
  for (const d of waiting.docs) {
    const readyAt = d.get("kitchen.readyAt")?.toMillis?.() ?? Date.now();
    if (Date.now() - readyAt > 10 * 60_000) await orgNotify(d.get("orgId"), d.get("branchId") ?? null, "rider_waiting", `No rider yet for #${d.id.slice(-6).toUpperCase()}`,
      "The food has been ready for 10 minutes. Offer it to more riders from Deliveries.", "#deliveries", `${d.id}_rider_waiting`).catch(() => undefined);
  }
  const late = await db.collection("orders").where("kitchen.status", "==", "awaiting_acceptance").where("kitchen.acceptBy", "<", Timestamp.now()).limit(100).get();
  for (const d of late.docs) {
    const o = d.data(), k = o.kitchen;
    const lateMin = (Date.now() - k.acceptBy.toMillis()) / 60_000;
    if (lateMin >= s.autoCancelMin) {
      const ok = await db.runTransaction(async (tx) => {
        const cur = (await tx.get(d.ref)).data();
        if (cur?.kitchen?.status !== "awaiting_acceptance") return false;
        tx.update(d.ref, { "kitchen.status": "cancelled", "kitchen.cancelReason": "Not accepted in time" });
        return true;
      });
      if (!ok) continue;
      const { refund } = await import("../escrow");
      await refund(d.id, `${o.sellerName} didn't respond in time`).catch((e) => logger.error("auto-cancel refund", d.id, String(e)));
      await db.collection("orgAudit").add({ orgId: o.orgId, actorUid: "system", action: "order.auto_cancelled", before: { status: "awaiting_acceptance" },
        after: { orderId: d.id, lateMin: Math.round(lateMin) }, at: FieldValue.serverTimestamp() });
      continue;
    }
    if (k.escalatedAt) continue;
    await d.ref.update({ "kitchen.escalatedAt": FieldValue.serverTimestamp() });
    const managers = await staffFor(o.orgId, o.branchId, "staff.manage");
    const people = managers.length ? managers : await staffFor(o.orgId, o.branchId, "orders.process");
    await Promise.all(people.map((m) => notify(m.uid, "Order waiting", `${d.id} hasn't been accepted. It will be cancelled in ${Math.round(s.autoCancelMin - lateMin)} min.`, "KITCHEN_ESCALATION").catch(() => undefined)));
    const contact = (await db.doc(`orgs/${o.orgId}`).get()).get("contact.phone");
    for (const to of new Set([contact, ...people.map((m) => m.msisdn)].filter(Boolean)))
      await sendTemplate("KITCHEN_WAITING", to, [d.id, Math.max(1, Math.round(lateMin + s.acceptMin))], d.id).catch(() => undefined);
  }
});

/* ================================================================ orders list and dashboard */

const range = (from: unknown, to: unknown) => {
  const f = Number(from), t = Number(to);
  const end = Number.isFinite(t) && t > 0 ? t : Date.now();
  const start = Number.isFinite(f) && f > 0 ? f : Date.parse(`${lusaka(end).date}T00:00:00+02:00`);
  if (end - start > 92 * 86_400_000) throw new HttpsError("invalid-argument", "Choose a range of at most 92 days.");
  return { start: Timestamp.fromMillis(start), end: Timestamp.fromMillis(end) };
};

async function ordersFor(orgId: string, m: Membership, from: unknown, to: unknown, branchId?: unknown) {
  const { start, end } = range(from, to);
  const snap = await db.collection("orders").where("orgId", "==", orgId).where("createdAt", ">=", start).where("createdAt", "<=", end).orderBy("createdAt", "desc").limit(2000).get();
  const b = typeof branchId === "string" && branchId ? branchId : null;
  return snap.docs.filter((d) => (isOrgRole(m.role) || (m.branchIds ?? []).includes(d.get("branchId"))) && (!b || d.get("branchId") === b));
}

/** Orders with money for people allowed to see orders (the kitchen uses tickets, which carry no money). */
export const merchant_orders = onCall(async (req) => {
  const { orgId, m } = await requireMember(req, req.data?.orgId, "orders.view");
  const docs = await ordersFor(orgId, m, req.data?.from, req.data?.to, req.data?.branchId);
  const q = String(req.data?.search ?? "").trim().toLowerCase();
  const ms = (t: any) => (t?.toMillis ? t.toMillis() : null);
  return { orders: docs.filter((d) => !q || d.id.toLowerCase().includes(q) || String(d.get("buyerName") ?? "").toLowerCase().includes(q)).slice(0, 300).map((d) => {
    const o = d.data();
    return { orderId: d.id, createdAt: ms(o.createdAt), branchId: o.branchId, branchName: o.branchName, mode: o.fulfilment ?? "delivery", state: o.state,
      kitchenStatus: o.kitchen?.status ?? null, paymentStatus: o.paymentStatus, customer: o.buyerName ?? "", items: (o.items ?? []).map((i: any) => ({ title: i.title, qty: i.qty, mods: i.mods ?? [] })),
      goodsNgwee: o.goodsNgwee, deliveryNgwee: o.deliveryNgwee, totalNgwee: o.totalNgwee, rider: o.riderName ?? null, rejectReason: o.kitchen?.rejectReason ?? null };
  }) };
});

export const merchant_dashboard = onCall(async (req) => {
  const { orgId, m } = await requireMember(req, req.data?.orgId, "reports.view");
  const docs = await ordersFor(orgId, m, req.data?.from, req.data?.to, req.data?.branchId);
  const ms = (t: any) => (t?.toMillis ? t.toMillis() : null);
  const rows: (DashOrder & { items: { title: string; qty: number }[] })[] = docs.map((d) => {
    const o = d.data(), k = o.kitchen ?? {};
    return { state: o.state, kitchenStatus: k.status, goodsNgwee: o.goodsNgwee ?? 0, totalNgwee: o.totalNgwee ?? 0, branchId: o.branchId, createdMs: ms(o.createdAt) ?? 0,
      paidMs: ms(k.paidAt), acceptedMs: ms(k.acceptedAt), preparingMs: ms(k.preparingAt), readyMs: ms(k.readyAt), items: o.items ?? [] };
  });
  const branches = (await db.collection(`orgs/${orgId}/branches`).get()).docs.filter((b) => isOrgRole(m.role) || (m.branchIds ?? []).includes(b.id));
  const top: Record<string, number> = {};
  for (const r of rows) if (!["rejected", "cancelled", "awaiting_payment"].includes(r.kitchenStatus ?? "")) for (const i of r.items) top[i.title] = (top[i.title] ?? 0) + i.qty;
  const hours: number[] = Array(24).fill(0);
  for (const r of rows) if (r.kitchenStatus !== "awaiting_payment") hours[Number(lusaka(r.createdMs).hhmm.slice(0, 2))]++;
  return { totals: dashboard(rows), byBranch: branches.map((b) => ({ branchId: b.id, name: b.get("name"), ...dashboard(rows.filter((r) => r.branchId === b.id)) })),
    topItems: Object.entries(top).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([title, qty]) => ({ title, qty })), ordersByHour: hours,
    note: "Gross and completed food values come from order records; commissions, fees and payable amounts arrive with the reconciliation centre." };
});

/* ================================================================ menu manager */

/** The restaurant's menu: its existing live and paused listings, with their restaurant fields. */
export const merchant_menu = onCall(async (req) => {
  const { orgId } = await requireMember(req, req.data?.orgId, "orders.view");
  const org = (await db.doc(`orgs/${orgId}`).get()).data()!;
  const snap = await db.collection("listings").where("sellerUid", "==", org.legacySellerUid).where("status", "in", ["live", "paused", "pending_review"]).limit(500).get();
  const branches = (await db.collection(`orgs/${orgId}/branches`).get()).docs.map((b) => ({ branchId: b.id, name: b.get("name"), stations: b.get("stations") ?? [DEFAULT_STATION] }));
  return { branches, items: snap.docs.map((d) => ({ listingId: d.id, title: d.get("title"), category: d.get("category"), priceNgwee: d.get("priceNgwee"), status: d.get("status"),
    thumbUrl: d.get("thumbUrl") ?? null, restaurant: d.get("restaurant") ?? { orgId } })) };
});

/**
 * Edits price and restaurant fields of one menu item. Price needs menu.price; options, station, windows and limits
 * need menu.edit; availability needs menu.availability (branch staff: their own branches only). Audited.
 */
export const merchant_menuUpdate = onCall(async (req) => {
  const listingId = str(req.data?.listingId, "item", 80);
  const { uid, orgId, m } = await requireMember(req, req.data?.orgId);
  const org = (await db.doc(`orgs/${orgId}`).get()).data()!;
  const ref = db.doc(`listings/${listingId}`), cur = (await ref.get()).data();
  if (!cur || cur.sellerUid !== org.legacySellerUid) throw new HttpsError("not-found", "Menu item not found.");
  const before: MenuFields = cur.restaurant ?? { orgId };
  const ch = (req.data?.changes ?? {}) as Record<string, any>;
  const next: Record<string, any> = { ...before, orgId };
  const upd: Record<string, unknown> = {};
  if ("priceNgwee" in ch) {
    if (!can(m, "menu.price")) throw new HttpsError("permission-denied", "Your role can't change prices.");
    const p = Math.round(Number(ch.priceNgwee));
    if (!Number.isFinite(p) || p <= 0 || p > 10_000_000) throw new HttpsError("invalid-argument", "Enter a valid price.");
    upd.priceNgwee = p;
  }
  if (["modifierGroups", "station", "windows", "dailyLimit", "branchPriceNgwee"].some((k) => k in ch)) {
    if (!can(m, "menu.edit")) throw new HttpsError("permission-denied", "Your role can't change the menu.");
    const stations = [...new Set((await db.collection(`orgs/${orgId}/branches`).get()).docs.flatMap((b) => b.get("stations") ?? [DEFAULT_STATION]))];
    try { Object.assign(next, cleanMenuFields({ ...before, ...ch }, orgId, stations)); } catch (e) { throw new HttpsError("invalid-argument", (e as Error).message); }
  }
  if ("availability" in ch || "branchAvailability" in ch) {
    const av = (v: unknown) => (v === "unavailable" || v === "sold_out" ? v : "available");
    if ("availability" in ch) {
      if (!can(m, "menu.availability") || !isOrgRole(m.role)) throw new HttpsError("permission-denied", "Only head office can change availability everywhere.");
      next.availability = av(ch.availability);
    }
    for (const [b, v] of Object.entries(ch.branchAvailability ?? {})) {
      if (!can(m, "menu.availability", b)) throw new HttpsError("permission-denied", "You can only change availability in your branches.");
      next.branchAvailability = { ...(next.branchAvailability ?? {}), [b]: av(v) };
    }
  }
  upd.restaurant = next;
  upd.updatedAt = FieldValue.serverTimestamp();
  await ref.update(upd);
  // Tell connected systems (not the integration that made the change — that would echo back).
  if (!uid.startsWith("integration_")) {
    const { emitIntegrationEvents } = await import("./integrations");
    await emitIntegrationEvents(orgId, "menu.updated", listingId, { listingId, title: cur.title, priceNgwee: upd.priceNgwee ?? cur.priceNgwee,
      availability: next.availability ?? "available", branchAvailability: next.branchAvailability ?? {} }, Date.now()).catch(() => undefined);
  }
  await db.collection("orgAudit").add({ orgId, actorUid: uid, action: "menu.updated", before: { listingId, priceNgwee: cur.priceNgwee, restaurant: before },
    after: { listingId, priceNgwee: upd.priceNgwee ?? cur.priceNgwee, restaurant: next }, at: FieldValue.serverTimestamp() });
  return { ok: true };
});

/** Kitchen stations and preparation time per branch. */
export const merchant_stations = onCall(async (req) => {
  const branchId = str(req.data?.branchId, "branch", 40);
  const { uid, orgId } = await requireMember(req, req.data?.orgId, "branches.manage", branchId);
  const ref = db.doc(`orgs/${orgId}/branches/${branchId}`), cur = (await ref.get()).data();
  if (!cur) throw new HttpsError("not-found", "Branch not found.");
  const stations = [...new Set(((req.data?.stations ?? []) as unknown[]).map((s) => String(s).trim().slice(0, 30)).filter(Boolean))].slice(0, 12);
  if (!stations.length) throw new HttpsError("invalid-argument", "Keep at least one station.");
  const prep = Math.round(Number(req.data?.prepMinutes ?? cur.prepMinutes ?? 20));
  if (!(prep >= 3 && prep <= 180)) throw new HttpsError("invalid-argument", "Preparation time must be 3–180 minutes.");
  await ref.update({ stations, prepMinutes: prep, updatedAt: FieldValue.serverTimestamp() });
  await db.collection("orgAudit").add({ orgId, actorUid: uid, action: "branch.kitchen", before: { stations: cur.stations ?? null, prepMinutes: cur.prepMinutes ?? null },
    after: { branchId, stations, prepMinutes: prep }, at: FieldValue.serverTimestamp() });
  return { stations, prepMinutes: prep };
});

/** Buyer: the pickup code of their own collection order. */
export const order_pickupCode = onCall(async (req) => {
  const { uid } = requireUser(req);
  const id = str(req.data?.orderId, "order", 40);
  const o = (await orderRef(id).get()).data();
  if (!o || o.buyerUid !== uid || o.fulfilment !== "collection") throw new HttpsError("not-found", "Order not found.");
  return { code: (await orderRef(id).collection("buyerOnly").doc("pickup").get()).get("code") ?? null, branchName: o.branchName, status: o.kitchen?.status ?? null };
});

