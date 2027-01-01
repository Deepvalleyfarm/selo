/**
 * Restaurant Phases 3–4 against the Firestore emulator, through the real functions:
 *   a collection order with options (priced on the server), payment → waits for acceptance (no rider), accept,
 *   station ticks, packing check, ready, wrong then right pickup code → released at the counter (ledger + guard);
 *   a delivery order rejected with a reason → refunded; an unaccepted order auto-cancelled; the money-free ticket;
 *   menu permissions; dashboard figures; and scenario D refusals (other restaurant, kitchen staff and money).
 */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.LIPILA_BASE_URL = "https://lipila.test";
process.env.LIPILA_API_KEY = "test-key";
process.env.LIPILA_CALLBACK_URL = "https://example.test/lipila_webhook";
process.env.LIPILA_WEBHOOK_SECRET = "whsec-test";
import { createHash } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";

let db: FirebaseFirestore.Firestore;
let K: typeof import("../src/restaurants/orders");
let E: typeof import("../src/escrow");
let O: typeof import("../src/restaurants/orgs");
const run = Date.now().toString(36);
const call = <T = any>(fn: any, req: any): Promise<T> => fn.run(req);
const as = (uid: string, data: unknown, role = "SELLER") => ({ data, auth: { uid, token: { role } }, rawRequest: {} }) as any;
const owner = `kOwn_${run}`, buyer = `kBuy_${run}`, cook = `kCook_${run}`, other = `kOther_${run}`;
const orgId = `org_${createHash("sha1").update(run).digest("hex").slice(0, 16)}`;
const branchId = `bch_${run}`, listing = `lst_burger_${run}`, plain = `lst_plain_${run}`;
let lipilaCalls: string[] = [];

beforeAll(async () => {
  db = (await import("../src/config")).db;
  K = await import("../src/restaurants/orders");
  E = await import("../src/escrow");
  O = await import("../src/restaurants/orgs");
  const L = await import("../src/lipila");
  L._setLipilaTransport((async (url: any) => { lipilaCalls.push(String(url)); return new Response(JSON.stringify({ status: "Pending", identifier: "LIP-1" }), { status: 200 }); }) as typeof fetch, async () => undefined);
  const allDay = Object.fromEntries(["sun", "mon", "tue", "wed", "thu", "fri", "sat"].map((d) => [d, { open: "00:00", close: "23:59" }]));
  await db.doc(`users/${owner}`).set({ role: "SELLER", fullName: "Bwalya Owner", storeName: "Crunchy King", msisdn: "+260971000001", payoutWallet: "+260971000001", accountStatus: "ACTIVE" });
  await db.doc(`users/${buyer}`).set({ role: "BUYER", fullName: "Mwila Buyer", msisdn: "+260971000002" });
  await db.doc(`orgs/${orgId}`).set({ name: "Crunchy King", status: "active", ownership: "independent", legacySellerUid: owner, ownerUid: owner, contact: { phone: "+260971000001" } });
  await db.doc(`orgs/${orgId}/branches/${branchId}`).set({ name: "Lusaka CBD", status: "active", serviceModes: ["delivery", "collection"], hours: allDay, lat: -15.42, lng: 28.28,
    stations: ["Grill", "Fryer"], prepMinutes: 15 });
  await db.doc(`orgMembers/${orgId}_${owner}`).set({ orgId, uid: owner, role: "owner", status: "active", branchIds: [] });
  await db.doc(`orgMembers/${orgId}_${cook}`).set({ orgId, uid: cook, role: "kitchen", status: "active", branchIds: [branchId] });
  const restaurant = { orgId, station: "Grill", modifierGroups: [{ id: "size", name: "Size", required: true, min: 1, max: 1, options: [{ id: "reg", name: "Regular", priceNgwee: 0 }, { id: "lg", name: "Large", priceNgwee: 1500 }] }] };
  await db.doc(`listings/${listing}`).set({ sellerUid: owner, title: "Crunchy Burger", priceNgwee: 6000, status: "live", stock: 50, restaurant });
  await db.doc(`listings/${plain}`).set({ sellerUid: owner, title: "Chips", priceNgwee: 2000, status: "live", stock: 50, restaurant: { orgId, station: "Fryer" } });
});

async function pay(orderId: string) {
  // Lipila confirms the collection (same path as the webhook / status check).
  await E.processLipilaEvent(`SELO-COL-${orderId}`, "Successful", "ok", {});
}

describe("collection order: accept → stations → packing → ready → pickup code", () => {
  let id = "";
  it("prices options on the server and refuses missing required options", async () => {
    await expect(call(E.order_create, as(buyer, { items: [{ listingId: listing, qty: 1 }], walletMsisdn: "0971000002", fulfilment: "collection" }, "BUYER"))).rejects.toThrow(/Size/);
    const r = await call(E.order_create, as(buyer, { items: [{ listingId: listing, qty: 2, mods: { size: ["lg"] } }, { listingId: plain, qty: 1 }], walletMsisdn: "0971000002", fulfilment: "collection", instructions: "No onions" }, "BUYER"));
    id = r.orderId;
    const o = (await db.doc(`orders/${id}`).get()).data()!;
    expect(o.goodsNgwee).toBe(2 * (6000 + 1500) + 2000);
    expect(o.deliveryNgwee).toBe(0);
    expect(o).toMatchObject({ orgId, branchId, fulfilment: "collection", instructions: "No onions", kitchen: { status: "awaiting_payment", items: [{ station: "Grill" }, { station: "Fryer" }] } });
    expect(o.items[0].mods).toEqual(["Large (+K15.00)"]);
    expect(o.kitchen.pickupHash).toMatch(/^[0-9a-f]{64}$/);
    expect((await db.doc(`orders/${id}/buyerOnly/pickup`).get()).get("code")).toMatch(/^\d{4}$/);
  });
  it("payment holds the order for the restaurant — no rider is called", async () => {
    await pay(id);
    const o = (await db.doc(`orders/${id}`).get()).data()!;
    expect(o.state).toBe("ESCROW_LOCKED");
    expect(o.kitchen.status).toBe("awaiting_acceptance");
    expect(o.kitchen.acceptBy.toMillis()).toBeGreaterThan(Date.now());
  });
  it("the kitchen can't accept (orders.process); the owner can; the ticket has no money", async () => {
    await expect(call(K.merchant_order, as(cook, { orgId, orderId: id, action: "accept" }, "BUYER"))).rejects.toThrow(/role can't/);
    expect(await call(K.merchant_order, as(owner, { orgId, orderId: id, action: "accept" }))).toEqual({ status: "accepted" });
    const o = (await db.doc(`orders/${id}`).get()).data()!;
    expect(o.state).toBe("ESCROW_LOCKED"); // collection: still no rider
    await (K.onRestaurantOrder as any).run({ params: { id }, data: { after: { data: () => o } } });
    const t = (await db.doc(`kitchenTickets/${id}`).get()).data()!;
    expect(t).toMatchObject({ orgId, branchId, status: "accepted", mode: "collection", instructions: "No onions", customer: "Mwila" });
    expect(JSON.stringify(t)).not.toMatch(/Ngwee|total|price/i);
  });
  it("ready needs every station and the packing check", async () => {
    await call(K.merchant_order, as(cook, { orgId, orderId: id, action: "item", idx: 0, done: true }, "BUYER"));
    expect((await db.doc(`orders/${id}`).get()).get("kitchen.status")).toBe("preparing");
    await expect(call(K.merchant_order, as(cook, { orgId, orderId: id, action: "ready" }, "BUYER"))).rejects.toThrow(/Fryer/);
    await call(K.merchant_order, as(cook, { orgId, orderId: id, action: "item", idx: 1, done: true }, "BUYER"));
    await expect(call(K.merchant_order, as(cook, { orgId, orderId: id, action: "ready" }, "BUYER"))).rejects.toThrow(/packing/);
    await call(K.merchant_order, as(cook, { orgId, orderId: id, action: "packed", packed: true }, "BUYER"));
    expect(await call(K.merchant_order, as(cook, { orgId, orderId: id, action: "ready" }, "BUYER"))).toEqual({ status: "ready" });
  });
  it("only the buyer's pickup code releases the order, once", async () => {
    const code = (await db.doc(`orders/${id}/buyerOnly/pickup`).get()).get("code") as string;
    const wrong = code === "0000" ? "1111" : "0000";
    await expect(call(K.merchant_order, as(owner, { orgId, orderId: id, action: "collected", code: wrong }))).rejects.toThrow(/wrong.*4 tries left/);
    expect((await db.doc(`orders/${id}`).get()).get("state")).toBe("ESCROW_LOCKED");
    lipilaCalls = [];
    expect(await call(K.merchant_order, as(owner, { orgId, orderId: id, action: "collected", code }))).toEqual({ status: "collected" });
    const o = (await db.doc(`orders/${id}`).get()).data()!;
    expect(o).toMatchObject({ state: "DELIVERED", escrowStatus: "RELEASED", riderPayoutStatus: "NONE", sellerPayoutStatus: "CREDITED", kitchen: { status: "collected" } });
    const legs = (await db.collection("escrow_ledger").where("orderId", "==", id).where("type", "==", "RELEASED").get()).docs.map((d) => d.get("leg")).sort();
    expect(legs).toEqual(["platform_fee", "seller_proceeds"]);
    expect((await db.doc(`escrow_releases/order_${id}`).get()).exists).toBe(true);
    expect(lipilaCalls.some((u) => u.includes("disburse"))).toBe(false); // no mobile money payout: credited to the Selo Ledger
    expect((await db.doc(`ledgers/${o.sellerUid}/entries/sale_${id}`).get()).get("net")).toBe(o.sellerCreditNgwee);
    await expect(call(K.merchant_order, as(owner, { orgId, orderId: id, action: "collected", code }))).rejects.toThrow(/collected/);
  });
});

describe("rejection, auto-cancel and access", () => {
  it("a rejection needs a reason and refunds the buyer", async () => {
    const r = await call(E.order_create, as(buyer, { items: [{ listingId: plain, qty: 1 }], walletMsisdn: "0971000002", fulfilment: "collection" }, "BUYER"));
    await pay(r.orderId);
    await expect(call(K.merchant_order, as(owner, { orgId, orderId: r.orderId, action: "reject", reason: "" }))).rejects.toThrow(/reason/);
    await call(K.merchant_order, as(owner, { orgId, orderId: r.orderId, action: "reject", reason: "Fryer broken" }));
    const o = (await db.doc(`orders/${r.orderId}`).get()).data()!;
    expect(o.state).toBe("REFUNDED"); expect(o.kitchen).toMatchObject({ status: "rejected", rejectReason: "Fryer broken" });
  });
  it("an order nobody accepts is cancelled and refunded", async () => {
    const r = await call(E.order_create, as(buyer, { items: [{ listingId: plain, qty: 1 }], walletMsisdn: "0971000002", fulfilment: "collection" }, "BUYER"));
    await pay(r.orderId);
    const { Timestamp } = await import("firebase-admin/firestore");
    await db.doc(`orders/${r.orderId}`).update({ "kitchen.acceptBy": Timestamp.fromMillis(Date.now() - 11 * 60_000) });
    await (K.scheduled_kitchenEscalation as any).run({});
    const o = (await db.doc(`orders/${r.orderId}`).get()).data()!;
    expect(o.kitchen.status).toBe("cancelled"); expect(o.state).toBe("REFUNDED");
  });
  it("another restaurant's staff and the kitchen can't see orders with money", async () => {
    await expect(call(K.merchant_orders, as(other, { orgId }))).rejects.toThrow(/don't have access/);
    await expect(call(K.merchant_orders, as(cook, { orgId }, "BUYER"))).rejects.toThrow(/role can't/);
    const mine = await call(K.merchant_orders, as(owner, { orgId }));
    expect(mine.orders.length).toBeGreaterThanOrEqual(3);
  });
  it("menu changes follow permissions; prices are validated; changes are audited", async () => {
    await expect(call(K.merchant_menuUpdate, as(cook, { orgId, listingId: listing, changes: { priceNgwee: 1 } }, "BUYER"))).rejects.toThrow(/can't change prices/);
    await expect(call(K.merchant_menuUpdate, as(owner, { orgId, listingId: listing, changes: { priceNgwee: -5 } }))).rejects.toThrow(/valid price/);
    await call(K.merchant_menuUpdate, as(owner, { orgId, listingId: plain, changes: { availability: "sold_out" } }));
    await expect(call(E.order_create, as(buyer, { items: [{ listingId: plain, qty: 1 }], walletMsisdn: "0971000002", fulfilment: "collection" }, "BUYER"))).rejects.toThrow(/sold out/);
    const audit = (await db.collection("orgAudit").where("orgId", "==", orgId).where("action", "==", "menu.updated").get()).size;
    expect(audit).toBe(1);
  });
  it("the dashboard adds up the same orders", async () => {
    const d = await call(K.merchant_dashboard, as(owner, { orgId }));
    expect(d.totals.completed).toBe(1);
    expect(d.totals.completedFoodNgwee).toBe(17000);
    expect(d.totals.cancelled).toBe(2);
    expect(d.topItems[0]).toEqual({ title: "Crunchy Burger", qty: 2 });
  });
  it("the buyer sees their pickup code; nobody else does", async () => {
    const r = await call(E.order_create, as(buyer, { items: [{ listingId: listing, qty: 1, mods: { size: ["reg"] } }], walletMsisdn: "0971000002", fulfilment: "collection" }, "BUYER"));
    expect((await call(K.order_pickupCode, as(buyer, { orderId: r.orderId }, "BUYER"))).code).toMatch(/^\d{4}$/);
    await expect(call(K.order_pickupCode, as(owner, { orderId: r.orderId }))).rejects.toThrow(/not found/i);
  });
});

describe("a seller who also runs a restaurant: other products skip the kitchen", () => {
  it("produce goes the normal marketplace way (Confirm & pack, then riders), not to the restaurant", async () => {
    const produce = `produce-${Date.now()}`;
    await db.doc(`listings/${produce}`).set({ sellerUid: owner, title: "Tomatoes (crate)", category: "Fresh produce", priceNgwee: 12000, status: "live", stock: 20 });
    const r = await call(E.order_create, as(buyer, { items: [{ listingId: produce, qty: 1 }], walletMsisdn: "0971000002", dropoff: "Woodlands", dropoffGeo: { lat: -15.43, lng: 28.31 } }, "BUYER"));
    const o = (await db.doc(`orders/${r.orderId}`).get()).data()!;
    expect(o.orgId ?? null).toBeNull();
    expect(o.kitchen ?? null).toBeNull();
    await pay(r.orderId);
    const paid = (await db.doc(`orders/${r.orderId}`).get()).data()!;
    expect(paid.kitchen ?? null).toBeNull();
    expect(paid.state === "BROADCASTING" || paid.awaitingPack === true).toBe(true);
  });
  it("Fast food listed by the same seller still goes to the kitchen", async () => {
    const meal = `meal-${Date.now()}`;
    await db.doc(`listings/${meal}`).set({ sellerUid: owner, title: "Nshima & chicken", category: "Fast food", priceNgwee: 5000, status: "live", stock: 20 });
    const r = await call(E.order_create, as(buyer, { items: [{ listingId: meal, qty: 1 }], walletMsisdn: "0971000002", fulfilment: "collection" }, "BUYER"));
    expect((await db.doc(`orders/${r.orderId}`).get()).get("orgId")).toBe(orgId);
  });
});

describe("a catering order above the payment limit, collected at the counter", () => {
  it("is paid in parts, reaches the kitchen only when fully paid, and closes both ledgers with the pickup code", async () => {
    const big = `catering-${Date.now()}`;
    await db.doc(`listings/${big}`).set({ sellerUid: owner, title: "Wedding catering", category: "Fast food", priceNgwee: 1_200_000, status: "live", stock: 20 });
    const { orderId: id } = await call(E.order_create, as(buyer, { items: [{ listingId: big, qty: 1 }], walletMsisdn: "0971000002", fulfilment: "collection", partPay: true }, "BUYER"));
    const get = async () => (await db.doc(`orders/${id}`).get()).data()!;
    expect(await get()).toMatchObject({ state: "INITIATED", deliveryNgwee: 0, payPlan: { payments: 2 } });
    await E.processLipilaEvent((await get()).payPlan.pending.ref, "Successful", "ok", {});
    expect((await get()).kitchen.status).toBe("awaiting_payment");
    await expect(call(K.merchant_order, as(owner, { orgId, orderId: id, action: "accept", prepMin: 20 }))).rejects.toThrow();
    const { order_api } = await import("../src/payments/orderPlan");
    await call(order_api, as(buyer, { action: "pay", orderId: id, walletMsisdn: "0971000002" }, "BUYER"));
    await E.processLipilaEvent((await get()).payPlan.pending.ref, "Successful", "ok", {});
    for (const d of [{ action: "accept", prepMin: 20 }, { action: "preparing" }, { action: "item", idx: 0, done: true }, { action: "packed", packed: true }, { action: "ready" }]) await call(K.merchant_order, as(owner, { orgId, orderId: id, ...d }));
    const code = (await db.doc(`orders/${id}/buyerOnly/pickup`).get()).get("code");
    await call(K.merchant_order, as(owner, { orgId, orderId: id, action: "collected", code }));
    const led = (await db.collection("escrow_ledger").where("orderId", "==", id).get()).docs.map((d) => d.data());
    const sum = (held: boolean) => led.filter((x) => (x.type === "HELD") === held).reduce((n, x) => n + x.amountNgwee, 0);
    expect(sum(true)).toBe((await get()).totalNgwee); expect(sum(false)).toBe(sum(true));
    const lines = (await db.collection("ledger_journal").where("ref", "==", id).get()).docs.flatMap((d) => d.get("lines"));
    expect(lines.filter((l: any) => l.account === "liability:escrow:order").reduce((n: number, l: any) => n + l.creditMinor - l.debitMinor, 0)).toBe(0);
  });
});
