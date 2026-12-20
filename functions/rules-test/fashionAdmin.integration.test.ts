/** Fashion Phase 5 on the emulator: back-office settings (Super Admin, audited), overview, seller collections. */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
import { beforeAll, describe, expect, it } from "vitest";
import { Timestamp } from "firebase-admin/firestore";

let db: FirebaseFirestore.Firestore;
let F: typeof import("../src/fashion"), B: typeof import("../src/fashion/browse");
const T = Date.now().toString(36);
const call = (fn: unknown, req: unknown) => (fn as any).run(req);
const as = (uid: string, data: Record<string, unknown>, role = "SELLER") => ({ data, auth: { uid, token: { role } }, rawRequest: {} });
const admin = (data: Record<string, unknown>, role = "super_admin") => ({ data, auth: { uid: `adm-${T}`, token: { admin: role, email: "ops@example.test" } }, rawRequest: {} });
const seller = `fx-seller-${T}`, other = `fx-other-${T}`, buyer = `fx-buyer-${T}`;
const ids: string[] = [];

beforeAll(async () => {
  db = (await import("../src/config")).db;
  F = await import("../src/fashion"); B = await import("../src/fashion/browse");
  await db.doc(`users/${seller}`).set({ role: "SELLER", storeName: "Style Hub", countryCode: "ZM" });
  await db.doc(`users/${buyer}`).set({ role: "BUYER", countryCode: "ZM" });
  for (const [i, t] of ["Summer dress", "Sun hat", "Sandals"].entries())
    ids.push((await db.collection("listings").add({ sellerUid: seller, sellerName: "Style Hub", title: t, category: "Fashion", status: "live", countryCode: "ZM", priceNgwee: 10_000 + i,
      publishedAt: Timestamp.now(), variants: [{ id: "v", size: "M", stock: 2 + i }], fashion: { audience: "women", productType: "Dresses" } })).id);
  ids.push((await db.collection("listings").add({ sellerUid: other, title: "Not mine", category: "Fashion", status: "live", countryCode: "ZM", publishedAt: Timestamp.now() })).id);
});

describe("Fashion back office", () => {
  it("Super Admin sets limits, extra product types and templates; others can't; changes are audited", async () => {
    await expect(call(F.admin_fashionConfig_save, admin({ aiDailyLimit: 10 }, "operations"))).rejects.toThrow(/role/);
    await expect(call(F.admin_fashionConfig_save, admin({ aiDailyLimit: 0 }))).rejects.toThrow(/between 1 and 500/);
    await expect(call(F.admin_fashionConfig_save, admin({ disabledTemplates: ["nope"] }))).rejects.toThrow(/Unknown template/);
    await expect(call(F.admin_fashionConfig_save, admin({ disabledTemplates: F.TEMPLATE_IDS }))).rejects.toThrow(/at least one/);
    const r = await call(F.admin_fashionConfig_save, admin({ enabled: true, aiDailyLimit: 12, maxPhotos: 6, productTypes: { clothing: ["Chitenge dresses", "Chitenge dresses"] }, disabledTemplates: ["fx_luxury"] }));
    expect(r).toMatchObject({ aiDailyLimit: 12, maxPhotos: 6, disabledTemplates: ["fx_luxury"] });
    expect(r.productTypes.clothing).toContain("Chitenge dresses"); expect(r.productTypes.clothing).toContain("Dresses");
    const s = await call(F.fashion_sizeSystems, as(seller, {}));
    expect(s).toMatchObject({ enabled: true, disabledTemplates: ["fx_luxury"], maxPhotos: 6 });
    expect((await db.collection("auditLogs").where("action", "==", "fashion.config").get()).size).toBeGreaterThanOrEqual(1);
  });
  it("overview counts live fashion listings, sizes and stock; moderators can read it", async () => {
    const o = await call(F.admin_fashionOverview, admin({}, "moderator"));
    expect(o.listings.live).toBeGreaterThanOrEqual(4); expect(o.listings.unitsInStock).toBeGreaterThanOrEqual(9);
    expect(o.recent.some((x: any) => x.title === "Summer dress" && x.sizes === 1)).toBe(true);
    await expect(call(F.admin_fashionOverview, admin({}, "support"))).rejects.toThrow(/role/);
  });
});

describe("Seller collections", () => {
  let cid = "";
  it("a seller groups their own products; other sellers' products are refused", async () => {
    await expect(call(F.seller_collection_save, as(seller, { name: "Summer Collection", listingIds: [ids[0], ids[3]] }))).rejects.toThrow(/your own products/);
    cid = (await call(F.seller_collection_save, as(seller, { name: "Summer Collection", listingIds: [ids[0], ids[1], ids[2]] }))).id;
    expect((await call(F.seller_collections, as(seller, {}))).collections[0]).toMatchObject({ name: "Summer Collection", listingIds: [ids[0], ids[1], ids[2]] });
    await expect(call(F.seller_collection_save, as(other, { id: cid, name: "Mine now", listingIds: [ids[3]] }))).rejects.toThrow(/not found/);
  });
  it("buyers see the collection and browse exactly its products, each with its own price", async () => {
    const list = await call(F.fashion_collections, as(buyer, {}, "BUYER"));
    expect(list.collections.some((c: any) => c.id === cid && c.count === 3 && c.sellerName === "Style Hub")).toBe(true);
    const r = await call(B.fashion_browse, as(buyer, { collectionId: cid, sort: "price_asc" }, "BUYER"));
    expect(r.items.map((x: any) => x.title)).toEqual(["Summer dress", "Sun hat", "Sandals"]);
    await call(F.seller_collection_delete, as(seller, { id: cid }));
    await expect(call(B.fashion_browse, as(buyer, { collectionId: cid }, "BUYER"))).rejects.toThrow(/no longer available/);
  });
});
