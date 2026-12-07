/**
 * Franchise Phase 4b — buyer charging protection, acceptance tests 12–20, on the Firestore emulator.
 * Buyers register and buy with no subscription; checkout charges only price + delivery + a disclosed notification fee;
 * backend APIs refuse any subscription/membership/access/franchise fee; a free notification costs nothing; a notification
 * event can't be charged twice; receipts itemise each line. Mutates notificationFees/pickup_sms (restored in afterAll).
 */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.LIPILA_BASE_URL = "https://lipila.test";
process.env.LIPILA_API_KEY = "test-key";
process.env.LIPILA_CALLBACK_URL = "https://example.test/lipila_webhook";
process.env.LIPILA_WEBHOOK_SECRET = "whsec-test";
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("firebase-admin/messaging", () => ({ getMessaging: () => ({ send: async () => "x", sendEachForMulticast: async () => ({ responses: [] }) }) }));
vi.mock("firebase-admin/database", () => ({ getDatabase: () => ({ ref: () => ({ set: async () => undefined, remove: async () => undefined }) }) }));

let db: FirebaseFirestore.Firestore;
let E: typeof import("../src/escrow");
let P: typeof import("../src/parcels");
let B: typeof import("../src/franchise/buyerFees");
let savedFee: Record<string, unknown> | undefined;
const T = Date.now().toString(36);
const call = <X = any>(fn: unknown, req: unknown): Promise<X> => (fn as any).run(req);
const errOf = async (p: Promise<unknown>) => { try { await p; return null; } catch (e: any) { return { code: e.code, message: String(e.message) }; } };
const buyer = `bfBuyer_${T}`, seller = `bfSeller_${T}`, listing = `lst_bf_${T}`;
const as = (data: Record<string, unknown>) => ({ data, auth: { uid: buyer, token: { role: "BUYER" } }, rawRequest: {} });
const DROP = { lat: -15.44, lng: 28.32 };
const base = { items: [{ listingId: listing, qty: 2 }], walletMsisdn: "0971300002", dropoff: "Woodlands", dropoffGeo: DROP };

beforeAll(async () => {
  db = (await import("../src/config")).db;
  E = await import("../src/escrow");
  P = await import("../src/parcels");
  B = await import("../src/franchise/buyerFees");
  const L = await import("../src/lipila");
  L._setLipilaTransport((async () => new Response(JSON.stringify({ status: "Pending", identifier: "LIP-B" }), { status: 200 })) as typeof fetch, async () => undefined);
  savedFee = (await db.doc("notificationFees/pickup_sms").get()).data();
  // 14: a plain registered buyer — no subscription, membership or access record of any kind
  await db.doc(`users/${buyer}`).set({ role: "BUYER", fullName: "Plain Buyer", msisdn: "+260971300002", accountStatus: "ACTIVE" });
  await db.doc(`users/${seller}`).set({ role: "SELLER", fullName: "Shop", storeName: "BF Shop", msisdn: "+260971300001", accountStatus: "ACTIVE", geo: { lat: -15.4167, lng: 28.2833 } });
  await db.doc(`listings/${listing}`).set({ sellerUid: seller, title: "Chitenge", priceNgwee: 12_000, status: "live", stock: 50 });
});
afterAll(async () => {
  if (savedFee) await db.doc("notificationFees/pickup_sms").set(savedFee); else await db.doc("notificationFees/pickup_sms").delete();
  B._clearNotificationFeeCache();
});

describe("12–16. buyers pay only price, delivery and disclosed notification fees", () => {
  it("14: a buyer with no subscription can quote and buy", async () => {
    const q = await call(E.order_quote, as(base));
    expect(q.goodsNgwee).toBe(24_000);
    const { orderId } = await call(E.order_create, as({ ...base, expectedDeliveryNgwee: q.deliveryNgwee }));
    expect(orderId).toMatch(/^SNC/);
  });
  it("12, 13, 15, 16: the order total is exactly goods + delivery (+ the SMS line the buyer chose); no subscription/membership/franchise line", async () => {
    const { orderId } = await call(E.order_create, as({ ...base, pickupSms: true }));
    const o = (await db.doc(`orders/${orderId}`).get()).data()!;
    expect(o.serviceFeeNgwee).toBe(0);
    expect(o.processingFeeNgwee).toBe(0);
    expect(o.totalNgwee).toBe(o.goodsNgwee + o.deliveryNgwee + o.pickupSmsFeeNgwee - o.smsCouponDiscountNgwee);
    expect(Object.keys(o).filter((k) => /subscription|membership|franchise|access/i.test(k))).toEqual([]);
    expect(B.forbiddenBuyerFields(o)).toEqual([]);
  });
});

describe("19. backend APIs reject buyer subscription or access fees", () => {
  it("order, quote and parcel endpoints refuse such fields whatever the client sends", async () => {
    for (const [fn, data] of [[E.order_create, { ...base, subscriptionFeeNgwee: 5000 }], [E.order_quote, { ...base, extras: { membershipFee: 100 } }],
      [E.order_create, { ...base, franchiseFeeNgwee: 1 }], [P.parcel_quote, { pickup: {}, dropoff: {}, accessFeeNgwee: 2000 }], [P.parcel_create, { platformAccess: true }]] as const) {
      const e = await errOf(call(fn, as(data as any)));
      expect(e?.code).toBe("invalid-argument");
      expect(e?.message).toMatch(/never charged/);
    }
  });
  it("config can't switch on a buyer platform or processing percentage", async () => {
    const A = await import("../src/admin");
    for (const k of ["buyerServiceFeePct", "paymentProcessingPct"]) {
      const e = await errOf(call(A.admin_updateConfig, { data: { changes: { [k]: 2 } }, auth: { uid: "sa", token: { admin: "super_admin", email: "sa@test" } }, rawRequest: {} }));
      expect(e?.code).toBe("invalid-argument");
    }
  });
});

describe("17–18. notification fees: free means free, and one charge per event", () => {
  it("only a Super Admin sets the fee; a charged fee needs disclosure text", async () => {
    const fin = { data: { service: "pickup_sms", feeNgwee: 200 }, auth: { uid: "f", token: { admin: "finance" } }, rawRequest: {} };
    expect((await errOf(call(B.admin_notificationFee_save, fin)))?.code).toBe("permission-denied");
    const sa = (data: any) => ({ data, auth: { uid: "sa", token: { admin: "super_admin", email: "sa@test" } }, rawRequest: {} });
    expect((await errOf(call(B.admin_notificationFee_save, sa({ service: "pickup_sms", feeNgwee: 200 }))))?.code).toBe("invalid-argument");
    await call(B.admin_notificationFee_save, sa({ service: "pickup_sms", feeNgwee: 200, disclosure: "K2.00 for a text when the rider collects your order." }));
    const q = await call(E.order_quote, as({ ...base, pickupSms: true }));
    expect(q.pickupSmsFeeNgwee).toBe(200);
    expect(q.pickupSmsAvailableFeeNgwee).toBe(200); // shown before the buyer opts in
  });
  it("18: the billable event is recorded once; a second charge for the same event fails", async () => {
    const { orderId } = await call(E.order_create, as({ ...base, pickupSms: true }));
    const c = (await db.doc(`notificationCharges/pickup_sms_${orderId}`).get()).data()!;
    expect(c).toMatchObject({ service: "pickup_sms", eventId: orderId, feeNgwee: 200, payerUid: buyer, kind: "order" });
    await expect(db.runTransaction(async (tx) => B.recordNotificationChargeInTx(tx, "pickup_sms", orderId, { payerUid: buyer, feeNgwee: 200, discountNgwee: 0, kind: "order" }))).rejects.toThrow();
  });
  it("17: configured as free → no charge line and no charge record", async () => {
    await call(B.admin_notificationFee_save, { data: { service: "pickup_sms", free: true }, auth: { uid: "sa", token: { admin: "super_admin", email: "sa@test" } }, rawRequest: {} });
    const { orderId } = await call(E.order_create, as({ ...base, pickupSms: true }));
    const o = (await db.doc(`orders/${orderId}`).get()).data()!;
    expect(o.pickupSmsFeeNgwee).toBe(0);
    expect(o.pickupSms.optIn).toBe(true);
    expect(o.totalNgwee).toBe(o.goodsNgwee + o.deliveryNgwee);
    expect((await db.doc(`notificationCharges/pickup_sms_${orderId}`).get()).exists).toBe(false);
  });
});

describe("20. buyer receipts itemise each charge", () => {
  it("receipt lines are goods, delivery and the notification fee, adding up to the total paid", async () => {
    await call(B.admin_notificationFee_save, { data: { service: "pickup_sms", feeNgwee: 150, disclosure: "K1.50 for a text when the rider collects your order." }, auth: { uid: "sa", token: { admin: "super_admin", email: "sa@test" } }, rawRequest: {} });
    const { orderId } = await call(E.order_create, as({ ...base, pickupSms: true }));
    const o = (await db.doc(`orders/${orderId}`).get()).data()!;
    await E.processLipilaEvent(o.lipilaCollectionRef, "Successful", "ok", {});
    const id = `rcpt_${createHash("sha256").update(o.lipilaCollectionRef).digest("hex").slice(0, 24)}`;
    const r = (await db.doc(`receipts/${id}`).get()).data()!;
    const labels = r.lines.map((l: any) => l.label);
    expect(labels[0]).toMatch(/Chitenge × 2/);
    expect(labels).toContain("Pickup SMS notification");
    expect(labels.some((l: string) => /^Delivery/.test(l))).toBe(true);
    expect(labels.some((l: string) => /subscription|membership|franchise|access/i.test(l))).toBe(false);
    expect(r.lines.reduce((a: number, l: any) => a + l.amountNgwee, 0)).toBe(r.totalNgwee);
  });
});
