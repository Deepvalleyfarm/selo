/**
 * Restaurant Phase 5 against the Firestore emulator: a contract (15% commission, 2% processing paid by the restaurant)
 * is applied at checkout and at release; the statement, CSV and totals agree with the ledger; reconciliation raises an
 * exception for a paid order cancelled without refund, a finance user resolves it with a note (audited), and the
 * rerun doesn't reopen it; a kitchen user and another restaurant are refused.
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
let F: typeof import("../src/restaurants/finance");
const run = Date.now().toString(36);
const call = <T = any>(fn: any, req: any): Promise<T> => fn.run(req);
const as = (uid: string, data: unknown, role = "SELLER") => ({ data, auth: { uid, token: { role } }, rawRequest: {} }) as any;
const owner = `fOwn_${run}`, buyer = `fBuy_${run}`, acct = `fAcct_${run}`, cook = `fCook_${run}`, stranger = `fStr_${run}`;
const orgId = `org_${createHash("sha1").update(`f${run}`).digest("hex").slice(0, 16)}`;
const branchId = `bch_f${run}`, listing = `lst_meal_${run}`;
const from = Date.now() - 60_000;

beforeAll(async () => {
  db = (await import("../src/config")).db;
  K = await import("../src/restaurants/orders");
  E = await import("../src/escrow");
  F = await import("../src/restaurants/finance");
  const L = await import("../src/lipila");
  L._setLipilaTransport((async () => new Response(JSON.stringify({ status: "Pending", identifier: "LIP-1" }), { status: 200 })) as typeof fetch, async () => undefined);
  const allDay = Object.fromEntries(["sun", "mon", "tue", "wed", "thu", "fri", "sat"].map((d) => [d, { open: "00:00", close: "23:59" }]));
  await db.doc(`users/${owner}`).set({ role: "SELLER", fullName: "Owner", storeName: "Nshima Hub", msisdn: "+260971100001", payoutWallet: "+260971100001", accountStatus: "ACTIVE" });
  await db.doc(`users/${buyer}`).set({ role: "BUYER", fullName: "Buyer", msisdn: "+260971100002" });
  await db.doc(`orgs/${orgId}`).set({ name: "Nshima Hub", status: "active", ownership: "independent", legacySellerUid: owner, ownerUid: owner });
  await db.doc(`orgs/${orgId}/branches/${branchId}`).set({ name: "Kabulonga", status: "active", serviceModes: ["collection"], hours: allDay, lat: -15.4, lng: 28.3, stations: ["Kitchen"], prepMinutes: 10 });
  await db.doc(`orgs/${orgId}/contracts/c1`).set({ effectiveFrom: "2026-01-01", commissionPct: 15, processingFeePct: 2, processingFeeParty: "restaurant", deliveryFeeParty: "customer",
    defaultDiscountFunding: "restaurant", settlementSchedule: "daily" });
  for (const [uid, role, b] of [[owner, "owner", []], [acct, "accountant", [branchId]], [cook, "kitchen", [branchId]]] as const)
    await db.doc(`orgMembers/${orgId}_${uid}`).set({ orgId, uid, role, status: "active", branchIds: b });
  await db.doc(`listings/${listing}`).set({ sellerUid: owner, title: "Nshima & Beef", priceNgwee: 10_000, status: "live", stock: 50, restaurant: { orgId, station: "Kitchen" } });
});

async function collectOrder() {
  const { orderId } = await call(E.order_create, as(buyer, { items: [{ listingId: listing, qty: 1 }], walletMsisdn: "0971100002", fulfilment: "collection" }, "BUYER"));
  await E.processLipilaEvent(`SELO-COL-${orderId}`, "Successful", "ok", {});
  return orderId as string;
}

describe("contract fees from checkout to release", () => {
  let id = "";
  it("the customer isn't charged the restaurant's processing fee; the contract is stored on the order", async () => {
    id = await collectOrder();
    const o = (await db.doc(`orders/${id}`).get()).data()!;
    expect(o).toMatchObject({ goodsNgwee: 10_000, processingFeeNgwee: 0, totalNgwee: 10_000, finance: { commissionPct: 15, restaurantProcessingNgwee: 200 },
      feeSnapshot: { restaurant: { commissionPct: 15, restaurantProcessingNgwee: 200 } } });
  });
  it("release pays goods − commission − processing", async () => {
    await call(K.merchant_order, as(owner, { orgId, orderId: id, action: "accept" }));
    await call(K.merchant_order, as(owner, { orgId, orderId: id, action: "item", idx: 0, done: true }));
    await call(K.merchant_order, as(owner, { orgId, orderId: id, action: "packed", packed: true }));
    await call(K.merchant_order, as(owner, { orgId, orderId: id, action: "ready" }));
    const code = (await db.doc(`orders/${id}/buyerOnly/pickup`).get()).get("code");
    await call(K.merchant_order, as(owner, { orgId, orderId: id, action: "collected", code }));
    const rel = Object.fromEntries((await db.collection("escrow_ledger").where("orderId", "==", id).where("type", "==", "RELEASED").get()).docs.map((d) => [d.get("leg"), d.get("amountNgwee")]));
    expect(rel).toEqual({ seller_proceeds: 8_300, platform_fee: 1_700 });
    const st = await call(F.merchant_orderStatement, as(acct, { orgId, orderId: id }));
    expect(st.statement).toMatchObject({ foodNgwee: 10_000, commissionNgwee: 1_500, restaurantProcessingNgwee: 200, payableNgwee: 8_300, releasedNgwee: 8_300, completed: true });
  });
});

describe("reconciliation centre", () => {
  let bad = "";
  it("a paid order cancelled without a refund is raised; resolving needs a note and is audited; reruns don't reopen it", async () => {
    bad = await collectOrder();
    await db.doc(`orders/${bad}`).update({ "kitchen.status": "rejected" }); // simulate a cancellation whose refund never happened
    await expect(call(F.merchant_runReconciliation, as(cook, { orgId, from }, "BUYER"))).rejects.toThrow(/role can't/);
    expect(await call(F.merchant_runReconciliation, as(acct, { orgId, from }))).toMatchObject({ opened: 1 });
    const r = await call(F.merchant_reconciliation, as(acct, { orgId, from }));
    const exc = r.exceptions.find((e: any) => e.orderId === bad);
    expect(exc).toMatchObject({ type: "refund_missing", status: "open", amountNgwee: 10_000 });
    expect(r.summary).toMatchObject({ ordersReceived: 2, ordersCompleted: 1, commissionNgwee: 1_500, processingFeesNgwee: 200, payableNgwee: 8_300 });
    expect(r.byBranch).toEqual([expect.objectContaining({ branchId, name: "Kabulonga", ordersCompleted: 1 })]);
    await expect(call(F.merchant_resolveException, as(acct, { orgId, id: exc.id, note: "ok" }))).rejects.toThrow(/Explain/);
    await call(F.merchant_resolveException, as(acct, { orgId, id: exc.id, note: "Refunded by hand, Lipila ref LIP-77" }));
    expect((await db.doc(`reconExceptions/${exc.id}`).get()).data()).toMatchObject({ status: "resolved", resolvedBy: acct });
    expect((await db.collection("orgAudit").where("orgId", "==", orgId).where("action", "==", "recon.resolved").get()).size).toBe(1);
    expect(await call(F.merchant_runReconciliation, as(acct, { orgId, from }))).toMatchObject({ opened: 0 });
    expect((await db.doc(`reconExceptions/${exc.id}`).get()).get("status")).toBe("resolved");
  });
  it("CSV export and settlements", async () => {
    const c = await call(F.merchant_reconciliationCsv, as(acct, { orgId, from }));
    expect(c.filename).toMatch(/\.csv$/); expect(c.csv.split("\n")).toHaveLength(3);
    const s = await call(F.merchant_settlements, as(owner, { orgId, from }));
    expect(s.settlements).toEqual([expect.objectContaining({ leg: "seller", amountNgwee: 8_300 })]);
  });
  it("kitchen staff and outsiders see no money", async () => {
    await expect(call(F.merchant_reconciliation, as(cook, { orgId, from }, "BUYER"))).rejects.toThrow(/role can't/);
    await expect(call(F.merchant_reconciliation, as(stranger, { orgId, from }))).rejects.toThrow();
  });
});
