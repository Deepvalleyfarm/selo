/** Seller Confirm & pack → riders get the delivery request → a rider accepts (no app change needed). */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.OPEN_API_ENC_KEY = "it-enc-key-0123456789";
process.env.SELO_RTDB_OFF = "1";
process.env.LIPILA_CALLBACK_URL = "https://example.test/lipila_webhook";
import { beforeAll, describe, expect, it, vi } from "vitest";
// No RTDB emulator here: the buyer live-tracking grant is a no-op.
vi.mock("firebase-admin/database", () => ({ getDatabase: () => ({ ref: () => ({ set: async () => undefined, remove: async () => undefined, update: async () => undefined }) }) }));
import { Timestamp } from "firebase-admin/firestore";

let db: FirebaseFirestore.Firestore;
let E: typeof import("../src/escrow"), SC: typeof import("../src/scheduled");
const T = Date.now().toString(36);
const as = (uid: string, data: Record<string, unknown>, role: string) => ({ data, auth: { uid, token: { role } }, rawRequest: {} });
const call = (fn: unknown, req: unknown) => (fn as any).run(req);
const seller = `cp-seller-${T}`, buyer = `cp-buyer-${T}`, zoneRider = `cp-rz-${T}`, nearRider = `cp-rn-${T}`, farRider = `cp-rf-${T}`;
const pickup = { lat: -15.4050, lng: 28.2450 }; // Lilanda

async function order(id: string, extra: Record<string, unknown> = {}) {
  await db.doc(`orders/${id}`).set({ state: "INITIATED", isParcel: false, buyerUid: buyer, sellerUid: seller, sellerName: "Test Agritech", buyerMsisdn: "+260971000001",
    walletMsisdn: "+260971000001", items: [{ listingId: `nolisting-${T}`, title: "Maize", qty: 1, unitNgwee: 10000 }], goodsNgwee: 10000, deliveryNgwee: 1100,
    totalNgwee: 11100, feeSnapshot: { riderPlatformFeePct: 8, socialFundPct: 5, flatPlatformFeeKwacha: 0 }, pickup: "Lilanda", dropoff: "Matero", distanceKm: 3,
    pickupGeo: pickup, dropoffGeo: { lat: -15.37, lng: 28.25 }, notifiedRiders: [], riderUid: null, timeline: {}, sellerPayoutStatus: "HELD", riderPayoutStatus: "HELD", ...extra });
}

beforeAll(async () => {
  db = (await import("../src/config")).db;
  E = await import("../src/escrow"); SC = await import("../src/scheduled");
  await db.doc(`zones/cp-zone-${T}`).set({ name: `CP Zone ${T}`, centre: pickup, radiusKm: 1, isActive: true });
  (await import("../src/geozones/store"))._resetGeoCache();
  for (const [u, extra] of [[zoneRider, { zoneIds: [`cp-zone-${T}`], geo: pickup }], [nearRider, { zoneIds: ["elsewhere"], geo: { lat: -15.43, lng: 28.27 } }],
    [farRider, { zoneIds: ["elsewhere"], geo: { lat: -12.8, lng: 28.2 } }]] as const) {
    await db.doc(`users/${u}`).set({ role: "RIDER", accountStatus: "ACTIVE", fullName: `Rider ${u}`, msisdn: "+260970000000" });
    await db.doc(`riderPresence/${u}`).set({ isOnline: true, activeCount: 0, lastPingAt: Timestamp.now(), ...extra });
  }
  await db.doc(`users/${seller}`).set({ role: "SELLER", fullName: "Seller", storeName: "Test Agritech" });
  await db.doc(`users/${buyer}`).set({ role: "BUYER", fullName: "Buyer" });
});

describe("Confirm & pack dispatch", () => {
  it("payment waits for the seller; Confirm & pack offers the order; a notified rider accepts", async () => {
    const id = `CP1-${T}`; await order(id);
    await E.processLipilaEvent(`SELO-COL-${id}`, "Successful", "ok", {});
    let o = (await db.doc(`orders/${id}`).get()).data()!;
    expect(o.state).toBe("ESCROW_LOCKED"); expect(o.awaitingPack).toBe(true); expect(o.notifiedRiders).toEqual([]);
    await expect(call(E.order_confirmPack, as(`someone-${T}`, { orderId: id }, "SELLER"))).rejects.toThrow(/not found/i);
    const r = await call(E.order_confirmPack, as(seller, { orderId: id }, "SELLER"));
    expect(r).toMatchObject({ ok: true, state: "BROADCASTING" });
    o = (await db.doc(`orders/${id}`).get()).data()!;
    expect(o.state).toBe("BROADCASTING"); expect(o.awaitingPack).toBe(false); expect(o.packedAt).toBeTruthy();
    // Packed orders go to every eligible rider in the area at once: zone riders + nearby riders (not far ones).
    expect(o.notifiedRiders).toEqual(expect.arrayContaining([zoneRider, nearRider])); expect(o.notifiedRiders).not.toContain(farRider);
    expect(o.dispatchDiag).toMatchObject({ inZone: 1, eligible: 2, round: 2 });
    // Rider app query: BROADCASTING + notifiedRiders contains me.
    const visible = await db.collection("orders").where("state", "==", "BROADCASTING").where("notifiedRiders", "array-contains", zoneRider).get();
    expect(visible.docs.map((d) => d.id)).toContain(id);
    // Pressing again is harmless (older apps don't catch errors).
    expect((await call(E.order_confirmPack, as(seller, { orderId: id }, "SELLER"))).ok).toBe(true);
    await call(E.rider_acceptOrder, as(zoneRider, { orderId: id }, "RIDER"));
    expect((await db.doc(`orders/${id}`).get()).data()).toMatchObject({ state: "RIDER_ASSIGNED", riderUid: zoneRider });
    expect((await call(E.order_confirmPack, as(seller, { orderId: id }, "SELLER"))).ok).toBe(true);
    // Until pickup everything stays locked in escrow.
    expect((await db.doc(`orders/${id}`).get()).get("sellerPayoutStatus")).toBe("HELD");
    expect((await db.collection("escrow_ledger").where("orderId", "==", id).where("type", "==", "RELEASED").get()).size).toBe(0);
    const before = (await db.doc(`riderWallets/${zoneRider}`).get()).get("availableNgwee") ?? 0;
    // Rider collects → seller credited to the Selo Ledger (no mobile money payout); the rider is not paid yet.
    await call(E.rider_markCollected, as(zoneRider, { orderId: id }, "RIDER"));
    o = (await db.doc(`orders/${id}`).get()).data()!;
    expect(o).toMatchObject({ state: "IN_TRANSIT", sellerPayoutStatus: "CREDITED" });
    expect((await db.doc(`sellerStats/${seller}`).get()).get("earningsNgwee")).toBe(o.sellerCreditNgwee);
    expect((await db.doc(`ledgers/${seller}/entries/sale_${id}`).get()).get("net")).toBe(o.sellerCreditNgwee);
    expect((await db.doc(`payouts/SELO-SELR-${id}`).get()).exists).toBe(false);
    const released = (await db.collection("escrow_ledger").where("orderId", "==", id).where("type", "==", "RELEASED").get()).docs.map((d) => d.get("leg")).sort();
    expect(released).toEqual(["platform_fee", "seller_proceeds"]);
    expect((await db.doc(`riderWallets/${zoneRider}`).get()).get("availableNgwee") ?? 0).toBe(before);
    await db.doc(`riderPresence/${zoneRider}`).update({ activeCount: 0 });
  });

  it("no rider in the pickup zone → nearby online riders get it; far riders do not", async () => {
    await db.doc(`riderPresence/${zoneRider}`).update({ isOnline: false });
    const id = `CP2-${T}`; await order(id, { state: "ESCROW_LOCKED" });
    await call(E.order_confirmPack, as(seller, { orderId: id }, "SELLER"));
    const o = (await db.doc(`orders/${id}`).get()).data()!;
    expect(o.notifiedRiders).toContain(nearRider); expect(o.notifiedRiders).not.toContain(farRider);
    expect(o.dispatchDiag).toMatchObject({ inZone: 0 });
    await db.doc(`riderPresence/${zoneRider}`).update({ isOnline: true });
  });

  it("packed orders wait longer before a no-rider refund", () => {
    const cfg = { broadcastTimeoutMin: 5, packedBroadcastTimeoutMin: 30 };
    expect(SC.broadcastWaitMin({}, cfg)).toBe(5);
    expect(SC.broadcastWaitMin({ packedAt: Timestamp.now() }, cfg)).toBe(30);
  });
});
