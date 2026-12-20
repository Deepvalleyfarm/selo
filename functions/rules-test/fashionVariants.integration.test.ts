/**
 * Fashion Phase 1 — sizes, colours and stock per variant, end to end on the emulator through the real callables
 * (PRD §18: 2–13, 19–21). Stock moves on payment and refund, per variant, exactly like products without sizes.
 */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.SELO_RTDB_OFF = "1";
process.env.SELO_SMS_SINK = "1";
process.env.LIPILA_CALLBACK_URL = "https://example.test/lipila_webhook";
import { beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("firebase-admin/database", () => ({ getDatabase: () => ({ ref: () => ({ set: async () => undefined, remove: async () => undefined, update: async () => undefined }) }) }));

let db: FirebaseFirestore.Firestore;
let E: typeof import("../src/escrow"), F: typeof import("../src/fashion"), L: typeof import("../src/listings");
const T = Date.now().toString(36);
const call = (fn: unknown, req: unknown) => (fn as any).run(req);
const as = (uid: string, data: Record<string, unknown>, role: string) => ({ data, auth: { uid, token: { role } }, rawRequest: {} });
const admin = (data: Record<string, unknown>, role = "super_admin") => ({ data, auth: { uid: `adm-${T}`, token: { admin: role, email: "ops@example.test" } }, rawRequest: {} });
const seller = `fv-seller-${T}`, other = `fv-other-${T}`, buyer = `fv-buyer-${T}`;
const SHOP = { lat: -15.4167, lng: 28.2833 }, DROP = { lat: -15.43, lng: 28.30 };
const listing = async (title: string, by = seller) => (await db.collection("listings").add({ sellerUid: by, title, category: "Fashion", priceNgwee: 25_000, status: "live", stock: 1, stockTracked: false, currency: "ZMW", countryCode: "ZM" })).id;
const get = async (id: string) => (await db.doc(`listings/${id}`).get()).data()!;
const stockOf = async (id: string, v: string) => (await get(id)).variants.find((x: any) => x.id === v)?.stock;
const save = (id: string, variants: unknown[], fashion?: unknown, by = seller) => call(F.seller_listingVariants_save, as(by, { listingId: id, variants, fashion }, "SELLER"));
const buy = (id: string, variantId: string | undefined, qty = 1) => call(E.order_create, as(buyer, { items: [{ listingId: id, qty, ...(variantId ? { variantId } : {}) }], walletMsisdn: "0971000002", dropoff: "Woodlands", dropoffGeo: DROP }, "BUYER"));

beforeAll(async () => {
  db = (await import("../src/config")).db;
  E = await import("../src/escrow"); F = await import("../src/fashion"); L = await import("../src/listings");
  await db.doc(`users/${seller}`).set({ role: "SELLER", fullName: "Fashion Seller", storeName: "Style Hub", countryCode: "ZM", storeLocation: { geo: SHOP } });
  await db.doc(`users/${other}`).set({ role: "SELLER", fullName: "Other", countryCode: "ZM" });
  await db.doc(`users/${buyer}`).set({ role: "BUYER", fullName: "Buyer", countryCode: "ZM", msisdn: "+260971000002" });
});

describe("Fashion switch and size systems", () => {
  it("off until a Super Admin switches it on (audited); sellers then see the size systems", async () => {
    const id = await listing("Tee");
    await db.doc("platformConfig/fashion").set({ enabled: false }); // start from off, whatever ran before
    await expect(save(id, [{ sizeSystem: "alpha", size: "M", stock: 1 }])).rejects.toThrow(/aren't switched on/);
    await expect(call(F.admin_fashionConfig_save, admin({ enabled: true }, "operations"))).rejects.toThrow(/role/);
    await call(F.admin_fashionConfig_save, admin({ enabled: true, sizeSystems: [{ id: "brand_jeans", label: "Brand jeans", kind: "numeric", sizes: ["28", "30", "32"] }] }));
    const r = await call(F.fashion_sizeSystems, as(seller, {}, "SELLER"));
    expect(r.enabled).toBe(true);
    expect(r.systems.map((s: any) => s.id)).toEqual(expect.arrayContaining(["alpha", "women_uk", "men_collar", "kids_age", "baby_months", "shoe_uk_adult", "shoe_us_women", "shoe_eu_adult", "brand_jeans"]));
    expect((await db.collection("auditLogs").where("action", "==", "fashion.config").get()).size).toBeGreaterThanOrEqual(1);
  });
});

describe("Sellers configure sizes, colours and stock (PRD §18: 2–7)", () => {
  it("men's shirt in several sizes; shoes in UK; kids by age; baby newborn/infant; stock per size", async () => {
    const shirt = await listing("Men's shirt");
    const r = await save(shirt, ["S", "M", "L", "XL"].map((size, i) => ({ sizeSystem: "alpha", size, stock: i + 1 })), { audience: "men", department: "clothing", productType: "Shirts" });
    expect(r.stock).toBe(10);
    expect(await get(shirt)).toMatchObject({ stock: 10, stockTracked: true, variantSizes: ["S", "M", "L", "XL"], fashion: { audience: "men", productType: "Shirts", brand: null } });
    const shoes = await listing("Men's casual sneakers");
    await save(shoes, [["6", 2], ["7", 5], ["8", 8], ["9", 4], ["10", 3]].map(([size, stock]) => ({ sizeSystem: "shoe_uk_adult", size, stock })));
    expect((await get(shoes)).variants.map((v: any) => `${v.size}:${v.stock}`)).toEqual(["6:2", "7:5", "8:8", "9:4", "10:3"]);
    const eu = await listing("Women's sneakers");
    await save(eu, ["36", "37", "38", "39", "40", "41", "42"].map((size, i) => ({ sizeSystem: "shoe_eu_adult", size, stock: i % 3 })));
    const kids = await listing("School uniform");
    await save(kids, ["6 yrs", "8 yrs", "10 yrs"].map((size) => ({ sizeSystem: "kids_age", size, stock: 3 })));
    const baby = await listing("Baby romper");
    await save(baby, ["Newborn", "0-3M", "3-6M"].map((size) => ({ sizeSystem: "baby_months", size, stock: 4 })));
    await expect(save(baby, [{ sizeSystem: "baby_months", size: "4T", stock: 1 }])).rejects.toThrow(/isn't a Baby/);
    expect((await db.collection(`listings/${baby}/inventoryLog`).get()).size).toBe(1);
  });
  it("colour × size combinations each have their own stock, SKU and price; only the owner can change them", async () => {
    const dress = await listing("Women's summer dress");
    const combos = ["Black", "Red"].flatMap((colour) => ["S", "M", "L"].map((size) => ({ colour, sizeSystem: "alpha", size, stock: colour === "Red" && size === "L" ? 0 : 2, sku: `DR-${colour}-${size}`, priceNgwee: size === "L" ? 27_000 : null })));
    await save(dress, combos);
    const v = (await get(dress)).variants;
    expect(v).toHaveLength(6);
    expect(v.find((x: any) => x.id === "red_alpha_l")).toMatchObject({ stock: 0, sku: "DR-RED-L", priceNgwee: 27_000 });
    expect((await get(dress)).variantColours).toEqual(["Black", "Red"]);
    await expect(save(dress, combos, undefined, other)).rejects.toThrow(/not found/);
    // A plain quantity edit from the old form can't overwrite stock per size.
    await call(L.listing_update, as(seller, { listingId: dress, changes: { stock: 99 } }, "SELLER"));
    expect((await get(dress)).stock).toBe(10);
  });
});

describe("Buying a size (PRD §18: 8–13)", () => {
  let dress = "";
  beforeAll(async () => {
    dress = await listing("Floral dress");
    await save(dress, [{ colour: "Black", sizeSystem: "alpha", size: "M", stock: 2 }, { colour: "Black", sizeSystem: "alpha", size: "L", stock: 0 },
      { colour: "Red", sizeSystem: "alpha", size: "M", stock: 1, priceNgwee: 30_000 }]);
  });
  it("a size must be chosen; sold-out and unknown sizes can't be bought; too many is refused", async () => {
    const q = (variantId?: string, qty = 1) => call(E.order_quote, as(buyer, { items: [{ listingId: dress, qty, ...(variantId ? { variantId } : {}) }], dropoffGeo: DROP }, "BUYER"));
    await expect(q()).rejects.toThrow(/Choose a size and colour for Floral dress/);
    await expect(q("black_alpha_l")).rejects.toThrow(/sold out/);
    await expect(q("blue_alpha_m")).rejects.toThrow(/no longer available/);
    await expect(q("red_alpha_m", 2)).rejects.toThrow(/Only 1/);
    expect((await q("red_alpha_m")).goodsNgwee).toBe(30_000); // the variant's own price
    expect((await q("black_alpha_m")).goodsNgwee).toBe(25_000);
    await expect(buy(dress, undefined)).rejects.toThrow(/Choose a size/);
    await expect(buy(dress, "black_alpha_l")).rejects.toThrow(/sold out/);
  });
  it("the order keeps the variant; payment takes stock from that variant only; a refund puts it back", async () => {
    const { orderId } = await buy(dress, "red_alpha_m");
    const o = (await db.doc(`orders/${orderId}`).get()).data()!;
    expect(o.items[0]).toMatchObject({ listingId: dress, variantId: "red_alpha_m", variantLabel: "Red / M", unitNgwee: 30_000 });
    expect(await stockOf(dress, "red_alpha_m")).toBe(1); // not taken until paid (existing rule)
    await E.processLipilaEvent(`SELO-COL-${orderId}`, "Successful", "ok", {});
    expect(await stockOf(dress, "red_alpha_m")).toBe(0);
    expect(await stockOf(dress, "black_alpha_m")).toBe(2);
    const l = await get(dress);
    expect(l.stock).toBe(2); expect(l.variantColours).toEqual(["Black"]); // red now sold out
    await expect(buy(dress, "red_alpha_m")).rejects.toThrow(/sold out/);
    await E.refund(orderId, "Seller couldn't supply it");
    expect((await db.doc(`orders/${orderId}`).get()).get("state")).toBe("REFUNDED");
    expect(await stockOf(dress, "red_alpha_m")).toBe(1); // back in stock, buyable again
    expect((await get(dress)).variantColours).toEqual(["Black", "Red"]);
    const log = (await db.collection(`listings/${dress}/inventoryLog`).where("orderId", "==", orderId).get()).docs.map((d) => d.get("action"));
    expect(log).toContain("variant.sold");
  });
  it("two buyers paying for the last one: stock never goes negative and the shortfall is recorded", async () => {
    const solo = await listing("Last pair");
    await save(solo, [{ sizeSystem: "shoe_uk_adult", size: "8", stock: 1 }]);
    const a = await buy(solo, "any_shoe-uk-adult_8"), b = await buy(solo, "any_shoe-uk-adult_8");
    await E.processLipilaEvent(`SELO-COL-${a.orderId}`, "Successful", "ok", {});
    await E.processLipilaEvent(`SELO-COL-${b.orderId}`, "Successful", "ok", {});
    expect(await stockOf(solo, "any_shoe-uk-adult_8")).toBe(0);
    expect((await db.collection("stockShortfalls").where("listingId", "==", solo).get()).size).toBe(1);
  });
});

describe("Products without sizes are unchanged (PRD §18: 19)", () => {
  it("a plain product is bought as before and can't take a variant", async () => {
    const pot = await listing("Clay pot");
    await db.doc(`listings/${pot}`).update({ category: "Home", stock: 3, stockTracked: true });
    await expect(buy(pot, "black_alpha_m")).rejects.toThrow(/doesn't come in sizes/);
    const { orderId } = await buy(pot, undefined);
    await E.processLipilaEvent(`SELO-COL-${orderId}`, "Successful", "ok", {});
    expect((await get(pot)).stock).toBe(2);
    expect((await db.doc(`orders/${orderId}`).get()).get("items")[0].variantId).toBeUndefined();
  });
});
