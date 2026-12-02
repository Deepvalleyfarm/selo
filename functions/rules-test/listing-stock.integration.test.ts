/** Listings saved without a quantity were shown as out of stock: repair, quantity edits, and stock movement on sales. */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.OPEN_API_ENC_KEY = "it-enc-key-0123456789";
import { describe, expect, it, beforeAll } from "vitest";

let db: FirebaseFirestore.Firestore; let L: typeof import("../src/listings");
const P = `ls${Date.now().toString(36)}`;
beforeAll(async () => { db = (await import("../src/config")).db; L = await import("../src/listings"); });
const seller = (uid: string) => ({ data: {}, auth: { uid, token: { role: "SELLER" } }, rawRequest: {} });

describe("listing stock", () => {
  it("new listings without a quantity are available (untracked); a quantity is tracked", () => {
    expect(L.stockFields(undefined)).toEqual({ stock: L.UNTRACKED_STOCK, stockTracked: false });
    expect(L.stockFields(0)).toEqual({ stock: L.UNTRACKED_STOCK, stockTracked: false });
    expect(L.stockFields(12)).toEqual({ stock: 12, stockTracked: true });
  });
  it("repairs listings wrongly saved with stock 0, leaving partner products and real sold-out alone", async () => {
    await db.doc(`listings/${P}_a`).set({ status: "live", stock: 0, availability: "In Stock", sellerUid: "s1" });
    await db.doc(`listings/${P}_b`).set({ status: "live", stock: 0, origin: { partnerId: "p1" } });
    await db.doc(`listings/${P}_c`).set({ status: "live", stock: 0, stockTracked: true });
    const r = await L.repairListingStock();
    expect(r.fixed).toBeGreaterThanOrEqual(1);
    expect((await db.doc(`listings/${P}_a`).get()).data()).toMatchObject({ stock: L.UNTRACKED_STOCK, stockTracked: false });
    expect((await db.doc(`listings/${P}_b`).get()).get("stock")).toBe(0);
    expect((await db.doc(`listings/${P}_c`).get()).get("stock")).toBe(0);
    expect((await L.repairListingStock()).fixed).toBe(0); // idempotent
  });
  it("sellers can set, clear or zero the quantity; tracked stock goes down on sale and back on refund", async () => {
    const id = `${P}_d`;
    await db.doc(`listings/${id}`).set({ status: "live", stock: L.UNTRACKED_STOCK, stockTracked: false, sellerUid: "s9" });
    await (L.listing_update as any).run({ ...seller("s9"), data: { listingId: id, changes: { stock: 3 } } });
    expect((await db.doc(`listings/${id}`).get()).data()).toMatchObject({ stock: 3, stockTracked: true });
    await L.adjustStock([{ listingId: id, qty: 2 }], -1);
    expect((await db.doc(`listings/${id}`).get()).get("stock")).toBe(1);
    await L.adjustStock([{ listingId: id, qty: 5 }], -1);
    expect((await db.doc(`listings/${id}`).get()).get("stock")).toBe(0);
    await L.adjustStock([{ listingId: id, qty: 2 }], 1);
    expect((await db.doc(`listings/${id}`).get()).get("stock")).toBe(2);
    await (L.listing_update as any).run({ ...seller("s9"), data: { listingId: id, changes: { stock: null } } });
    expect((await db.doc(`listings/${id}`).get()).data()).toMatchObject({ stock: L.UNTRACKED_STOCK, stockTracked: false });
    await L.adjustStock([{ listingId: id, qty: 2 }], -1);
    expect((await db.doc(`listings/${id}`).get()).get("stock")).toBe(L.UNTRACKED_STOCK); // untracked: unchanged
    await (L.listing_update as any).run({ ...seller("s9"), data: { listingId: id, changes: { stock: 0 } } });
    expect((await db.doc(`listings/${id}`).get()).data()).toMatchObject({ stock: 0, stockTracked: true });
  });
});
