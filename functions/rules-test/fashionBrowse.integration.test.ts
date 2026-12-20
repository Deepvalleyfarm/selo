/** Fashion hub (Phase 4) on the emulator: country, sections, in-stock size/colour, price sort, pages and facets. */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
import { beforeAll, describe, expect, it } from "vitest";
import { Timestamp } from "firebase-admin/firestore";

let db: FirebaseFirestore.Firestore;
let B: typeof import("../src/fashion/browse");
const T = Date.now().toString(36);
const call = (fn: unknown, req: unknown) => (fn as any).run(req);
const as = (uid: string, data: Record<string, unknown>) => ({ data, auth: { uid, token: { role: "BUYER" } }, rawRequest: {} });
const buyer = `fb-buyer-${T}`, mwBuyer = `fb-mw-${T}`, tag = `fb${T}`;

beforeAll(async () => {
  db = (await import("../src/config")).db;
  B = await import("../src/fashion/browse");
  await db.doc(`users/${buyer}`).set({ role: "BUYER", countryCode: "ZM" });
  await db.doc(`users/${mwBuyer}`).set({ role: "BUYER", countryCode: "MW" });
  const add = (title: string, i: number, extra: Record<string, unknown>) => db.collection("listings").add({ title, sellerUid: `fb-seller-${T}`, category: "Fashion", status: "live",
    countryCode: "ZM", stock: 5, priceNgwee: 10_000 + i * 1_000, publishedAt: Timestamp.fromMillis(Date.now() - i * 1000), tags: [tag], ...extra });
  await add("Red dress", 1, { fashion: { audience: "women", department: "clothing", productType: "Dresses" }, variantSizes: ["M"], variantColours: ["Red"] });
  await add("Black dress", 2, { fashion: { audience: "women", department: "clothing", productType: "Dresses" }, variantSizes: ["S", "M"], variantColours: ["Black"], discountPct: 20 });
  await add("Men's sneakers", 3, { fashion: { audience: "men", department: "footwear", productType: "Sneakers" }, variantSizes: ["8", "9"], variantColours: [] });
  await add("Baby romper", 4, { fashion: { audience: "babies", department: "clothing", productType: "Baby clothing" }, variantSizes: ["0-3M"] });
  await add("Malawi shirt", 5, { countryCode: "MW", fashion: { audience: "men", department: "clothing" } });
  for (let i = 0; i < 26; i++) await add(`Tee ${i}`, 10 + i, { fashion: { audience: "unisex", department: "clothing", productType: "T-shirts & tops" }, variantSizes: ["L"] });
});

describe("fashion hub", () => {
  it("women's section with size M, cheapest first; Malawi listings stay in Malawi", async () => {
    const r = await call(B.fashion_browse, as(buyer, { section: "women", size: "M", sort: "price_asc" }));
    const mine = r.items.filter((x: any) => x.tags.includes(tag)).map((x: any) => x.title);
    expect(mine.slice(0, 2)).toEqual(["Black dress", "Red dress"]); // 12,000 less 20% < 11,000
    expect(mine).not.toContain("Tee 0"); // unisex tees are in size L only
  });
});

describe("fashion hub sections, colours, pages", () => {
  it("footwear, baby and colour filters; facets come from the section", async () => {
    const shoes = (await call(B.fashion_browse, as(buyer, { section: "footwear" }))).items.filter((x: any) => x.tags.includes(tag)).map((x: any) => x.title);
    expect(shoes).toEqual(["Men's sneakers"]);
    const baby = (await call(B.fashion_browse, as(buyer, { section: "baby" }))).items.filter((x: any) => x.tags.includes(tag)).map((x: any) => x.title);
    expect(baby).toEqual(["Baby romper"]);
    const black = await call(B.fashion_browse, as(buyer, { section: "women", colour: "black" }));
    expect(black.items.filter((x: any) => x.tags.includes(tag)).map((x: any) => x.title)).toEqual(["Black dress"]);
    expect(black.facets.colours.map((c: any) => c.value)).toEqual(expect.arrayContaining(["Red", "Black"]));
    expect(black.items[0].fromNgwee).toBe(9_600);
  });
  it("pages of 24; another country's buyer doesn't see Zambian listings", async () => {
    const p1 = await call(B.fashion_browse, as(buyer, { section: "men" }));
    expect(p1.items.length).toBe(24); expect(p1.nextOffset).toBe(24);
    const p2 = await call(B.fashion_browse, as(buyer, { section: "men", offset: 24 }));
    expect(p2.items.map((x: any) => x.id)).not.toContain(p1.items[0].id);
    const mw = (await call(B.fashion_browse, as(mwBuyer, {}))).items.filter((x: any) => x.tags.includes(tag)).map((x: any) => x.title);
    expect(mw).toEqual(["Malawi shirt"]);
  });
});
