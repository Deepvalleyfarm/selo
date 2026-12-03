/**
 * Order lifecycle fixes, end to end on the Firestore emulator:
 * confirmed orders stay confirmed · riders notified on pack · offline riders see open orders · one rider per order ·
 * seller-app Confirm & pack result · 60-minute auto-cancel with a single refund (confirm at 59 vs 61 minutes).
 */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.OPEN_API_ENC_KEY = "it-enc-key-0123456789";
process.env.SELO_RTDB_OFF = "1";
process.env.LIPILA_CALLBACK_URL = "https://example.test/lipila_webhook";
import { beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("firebase-admin/database", () => ({ getDatabase: () => ({ ref: () => ({ set: async () => undefined, remove: async () => undefined, update: async () => undefined }) }) }));
import { Timestamp } from "firebase-admin/firestore";

let db: FirebaseFirestore.Firestore;
let E: typeof import("../src/escrow"), SC: typeof import("../src/scheduled");
const T = Date.now().toString(36);
const as = (uid: string, data: Record<string, unknown>, role: string) => ({ data, auth: { uid, token: { role } }, rawRequest: {} });
const call = (fn: unknown, req: unknown) => (fn as any).run(req);
const seller = `ol-seller-${T}`, agent = `ol-agent-${T}`, buyer = `ol-buyer-${T}`;
const zoneRider = `ol-rz-${T}`, nearRider = `ol-rn-${T}`, lateRider = `ol-late-${T}`, farRider = `ol-far-${T}`;
const pickup = { lat: -15.3000, lng: 28.4000 };
const zone = `ol-zone-${T}`;
const minAgo = (m: number) => Timestamp.fromMillis(Date.now() - m * 60_000);
const get = async (id: string) => (await db.doc(`orders/${id}`).get()).data()!;

async function order(id: string, extra: Record<string, unknown> = {}) {
  await db.doc(`orders/${id}`).set({ state: "ESCROW_LOCKED", isParcel: false, buyerUid: buyer, sellerUid: seller, agentUid: agent, sellerName: "OL Shop", buyerMsisdn: "+260971000002",
    walletMsisdn: "+260971000002", items: [{ listingId: `nolisting-${T}`, title: "Beans", qty: 1, unitNgwee: 10000 }], goodsNgwee: 10000, deliveryNgwee: 1100,
    totalNgwee: 11100, feeSnapshot: { riderPlatformFeePct: 8, socialFundPct: 5, flatPlatformFeeKwacha: 0 }, pickup: "Chelston", dropoff: "Avondale", distanceKm: 3,
    pickupGeo: pickup, dropoffGeo: { lat: -15.38, lng: 28.37 }, notifiedRiders: [], riderUid: null, timeline: {}, sellerPayoutStatus: "HELD", riderPayoutStatus: "HELD",
    paymentStatus: "PAID", createdAt: minAgo(5), ...extra });
}
async function rider(u: string, presence: Record<string, unknown>) {
  await db.doc(`users/${u}`).set({ role: "RIDER", accountStatus: "ACTIVE", fullName: `Rider ${u}`, msisdn: "+260970000000" });
  await db.doc(`riderZones/${u}`).set({ activeZoneIds: presence.zoneIds ?? [] });
  await db.doc(`riderPresence/${u}`).set({ isOnline: true, activeCount: 0, lastPingAt: Timestamp.now(), ...presence });
  await db.doc(`riderWallets/${u}`).set({ activeCount: 0 });
}
const pushes = async (u: string, type: string) => (await db.collection(`notifications/${u}/items`).where("type", "==", type).get()).size;

beforeAll(async () => {
  db = (await import("../src/config")).db;
  E = await import("../src/escrow"); SC = await import("../src/scheduled");
  await db.doc(`zones/${zone}`).set({ name: `OL Zone ${T}`, centre: pickup, radiusKm: 1, isActive: true });
  (await import("../src/geozones/store"))._resetGeoCache();
  await rider(zoneRider, { zoneIds: [zone], geo: pickup });
  await rider(nearRider, { zoneIds: ["elsewhere"], geo: { lat: -15.32, lng: 28.42 } });
  await rider(farRider, { zoneIds: ["elsewhere"], geo: { lat: -12.8, lng: 28.2 } });
  await rider(lateRider, { zoneIds: [zone], geo: pickup, isOnline: false });
  await db.doc(`users/${seller}`).set({ role: "SELLER", fullName: "Seller", storeName: "OL Shop" });
  await db.doc(`users/${buyer}`).set({ role: "BUYER", fullName: "Buyer" });
});

describe("Defect 4 · seller-app Confirm & pack (one endpoint, same result for every client)", () => {
  it("seller and the listing's agent can confirm; others can't; result carries the confirmed state", async () => {
    const id = `OL4-${T}`; await order(id);
    await expect(call(E.order_confirmPack, as(`stranger-${T}`, { orderId: id }, "SELLER"))).rejects.toThrow(/not found/i);
    const r = await call(E.order_confirmPack, as(agent, { orderId: id }, "AGENT"));
    expect(r).toMatchObject({ ok: true, state: "BROADCASTING", confirmed: true });
    expect(await get(id)).toMatchObject({ state: "BROADCASTING", packedBy: agent, awaitingPack: false });
    expect((await get(id)).sellerConfirmedAt).toBeTruthy();
    // Repeated taps (home tab, Orders tab, notification) are harmless and report the same thing.
    expect(await call(E.order_confirmPack, as(seller, { orderId: id }, "SELLER"))).toMatchObject({ ok: true, state: "BROADCASTING", confirmed: true });
  });
  it("a cancelled order reports why instead of failing silently", async () => {
    const id = `OL4b-${T}`; await order(id, { state: "REFUNDED" });
    expect(await call(E.order_confirmPack, as(seller, { orderId: id }, "SELLER"))).toMatchObject({ ok: false, confirmed: false, message: expect.stringMatching(/cancelled/) });
  });
});

describe("Defect 1 · confirmed orders stay confirmed", () => {
  it("late payment callback, no-rider timeout and auto-cancel never undo a confirmation", async () => {
    const id = `OL1-${T}`; await order(id, { state: "INITIATED", createdAt: minAgo(2) });
    await E.processLipilaEvent(`SELO-COL-${id}`, "Successful", "ok", {});
    await call(E.order_confirmPack, as(seller, { orderId: id }, "SELLER"));
    expect((await get(id)).state).toBe("BROADCASTING");
    // Same approval delivered again (webhook retry / status poll): no state change, no "awaiting pack" flag.
    await E.processLipilaEvent(`SELO-COL-${id}`, "Successful", "ok", {});
    let o = await get(id);
    expect(o.state).toBe("BROADCASTING"); expect(o.awaitingPack).toBe(false);
    // Nobody accepts for a long time: a confirmed order is never refunded by the rider timeout, operations are alerted.
    await db.doc(`orders/${id}`).update({ broadcastAt: minAgo(120), createdAt: minAgo(121) });
    await (SC.scheduled_broadcastTimeout as any).run({});
    o = await get(id);
    expect(o.state).toBe("BROADCASTING"); expect(o.noRiderAlertAt).toBeTruthy();
    expect((await db.collection("opsAlerts").where("orderId", "==", id).where("type", "==", "NO_RIDER_PACKED").get()).size).toBe(1);
    // The 60-minute job never touches it either, even with a stale "ESCROW_LOCKED" read.
    expect(await E.autoCancelUnconfirmed(id)).toBe(false);
    expect((await get(id)).state).toBe("BROADCASTING");
  });
  it("a refund built on a stale read can't overwrite a newer state", async () => {
    const id = `OL1b-${T}`; await order(id, { createdAt: minAgo(61) });
    await db.doc(`orders/${id}`).update({ state: "BROADCASTING", packedAt: Timestamp.now(), sellerConfirmedAt: Timestamp.now() });
    expect(await E.refund(id, "test", { onlyIfUnconfirmed: true })).toBe(false);
    expect((await get(id)).state).toBe("BROADCASTING");
  });
});

describe("Defect 2 · riders notified on pack; exactly one rider gets the order", () => {
  it("every eligible rider in the area (zone + nearby) is notified at once; far riders are not", async () => {
    const id = `OL2-${T}`; await order(id);
    const before = { z: await pushes(zoneRider, "NEW_ORDER_AVAILABLE"), n: await pushes(nearRider, "NEW_ORDER_AVAILABLE") };
    await call(E.order_confirmPack, as(seller, { orderId: id }, "SELLER"));
    const o = await get(id);
    expect(o.notifiedRiders).toEqual(expect.arrayContaining([zoneRider, nearRider]));
    expect(o.notifiedRiders).not.toContain(farRider); expect(o.notifiedRiders).not.toContain(lateRider);
    expect(await pushes(zoneRider, "NEW_ORDER_AVAILABLE")).toBe(before.z + 1);
    expect(await pushes(nearRider, "NEW_ORDER_AVAILABLE")).toBe(before.n + 1);
  });
  it("two riders accept at the same time → one wins, the other is told it's taken", async () => {
    const id = `OL2b-${T}`; await order(id);
    await call(E.order_confirmPack, as(seller, { orderId: id }, "SELLER"));
    const results = await Promise.allSettled([call(E.rider_acceptOrder, as(zoneRider, { orderId: id }, "RIDER")), call(E.rider_acceptOrder, as(nearRider, { orderId: id }, "RIDER"))]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const lost = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(String(lost.reason)).toMatch(/already taken|already-exists|precondition|contention|aborted/i);
    const o = await get(id);
    expect(o.state).toBe("RIDER_ASSIGNED"); expect([zoneRider, nearRider]).toContain(o.riderUid);
    const w = await Promise.all([zoneRider, nearRider].map(async (u) => (await db.doc(`riderWallets/${u}`).get()).get("activeCount") ?? 0));
    expect(w.reduce((a, b) => a + b, 0)).toBe(1);
    for (const u of [zoneRider, nearRider]) { await db.doc(`riderWallets/${u}`).update({ activeCount: 0 }); await db.doc(`riderPresence/${u}`).update({ activeCount: 0 }); }
  });
});

describe("Defect 3 · riders who were offline see unassigned packed orders", () => {
  it("going online (or opening Jobs) lists open orders in the area, not ones another rider took", async () => {
    const open = `OL3-${T}`, taken = `OL3t-${T}`;
    await order(open); await order(taken);
    await call(E.order_confirmPack, as(seller, { orderId: open }, "SELLER"));
    await call(E.order_confirmPack, as(seller, { orderId: taken }, "SELLER"));
    await call(E.rider_acceptOrder, as(nearRider, { orderId: taken }, "RIDER"));
    expect((await get(open)).notifiedRiders).not.toContain(lateRider);
    // Late rider comes online.
    await call(E.rider_setPresence, as(lateRider, { online: true }, "RIDER"));
    expect((await get(open)).notifiedRiders).toContain(lateRider);
    expect((await get(taken)).notifiedRiders ?? []).not.toContain(lateRider);
    expect(await pushes(lateRider, "NEW_ORDER_AVAILABLE")).toBeGreaterThanOrEqual(1);
    // Rider app list = BROADCASTING orders that include me.
    const list = await db.collection("orders").where("state", "==", "BROADCASTING").where("notifiedRiders", "array-contains", lateRider).get();
    expect(list.docs.map((d) => d.id)).toContain(open); expect(list.docs.map((d) => d.id)).not.toContain(taken);
    // Pull endpoint (Jobs screen open) returns the same.
    const r = await call(E.rider_openOrders, as(lateRider, {}, "RIDER"));
    expect(r.orderIds).toContain(open); expect(r.orderIds).not.toContain(taken);
    // A far rider coming online does not get it.
    expect((await call(E.rider_openOrders, as(farRider, {}, "RIDER"))).orderIds).not.toContain(open);
    await db.doc(`riderWallets/${nearRider}`).update({ activeCount: 0 }); await db.doc(`riderPresence/${nearRider}`).update({ activeCount: 0 });
  });
});

describe("Defect 5 · 60-minute auto-cancel with a single full refund", () => {
  it("unconfirmed at 61 minutes → cancelled + refunded once, reason and refund transaction recorded", async () => {
    const id = `OL5-${T}`; await order(id, { createdAt: minAgo(61), awaitingPack: true, awaitingPackSince: minAgo(61) });
    const young = `OL5y-${T}`; await order(young, { createdAt: minAgo(59) });
    await (SC.scheduled_unconfirmedCancel as any).run({});
    const o = await get(id);
    expect(o).toMatchObject({ state: "REFUNDED", cancelReason: "SELLER_NOT_CONFIRMED", cancelledBy: "system", escrowStatus: "REFUNDED", refundTxRef: `SELO-REF-${id}` });
    expect((await db.doc(`payouts/SELO-REF-${id}`).get()).data()).toMatchObject({ leg: "refund", amountNgwee: 11100, uid: buyer, orderId: id });
    expect((await get(young)).state).toBe("ESCROW_LOCKED"); // 59 minutes: not yet
    // Running again (next minute, or two instances) refunds nothing more.
    await (SC.scheduled_unconfirmedCancel as any).run({});
    expect(await E.autoCancelUnconfirmed(id)).toBe(false);
    const refunds = await db.collection("escrow_ledger").where("orderId", "==", id).where("type", "==", "REFUNDED").get();
    expect(refunds.size).toBe(1);
    // Seller taps Confirm & pack at minute 61, after the cancel: refused with the reason.
    expect(await call(E.order_confirmPack, as(seller, { orderId: id }, "SELLER"))).toMatchObject({ ok: false, confirmed: false });
    expect((await get(id)).state).toBe("REFUNDED");
  });
  it("seller confirms at minute 59 → not cancelled at 61 or later", async () => {
    const id = `OL5b-${T}`; await order(id, { createdAt: minAgo(59) });
    expect(await call(E.order_confirmPack, as(seller, { orderId: id }, "SELLER"))).toMatchObject({ ok: true, confirmed: true });
    await db.doc(`orders/${id}`).update({ createdAt: minAgo(61) });  // time passes
    await (SC.scheduled_unconfirmedCancel as any).run({});
    expect(await E.autoCancelUnconfirmed(id, Date.now() + 3_600_000)).toBe(false);
    expect((await get(id)).state).toBe("BROADCASTING");
    expect((await db.doc(`payouts/SELO-REF-${id}`).get()).exists).toBe(false);
  });
  it("seller taps Confirm & pack at minute 61 before the job ran → the 60-minute rule wins (cancelled, refunded once)", async () => {
    const id = `OL5c-${T}`; await order(id, { createdAt: minAgo(61) });
    expect(await call(E.order_confirmPack, as(seller, { orderId: id }, "SELLER"))).toMatchObject({ ok: false, state: "REFUNDED", confirmed: false });
    expect(await get(id)).toMatchObject({ state: "REFUNDED", cancelReason: "SELLER_NOT_CONFIRMED" });
    await (SC.scheduled_unconfirmedCancel as any).run({});
    expect((await db.collection("escrow_ledger").where("orderId", "==", id).where("type", "==", "REFUNDED").get()).size).toBe(1);
  });
});
