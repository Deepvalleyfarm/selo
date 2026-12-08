/**
 * Local-currency commerce (emulator): orders outside Zambia are priced, collected and refunded in the seller's country
 * currency with that country's own fees; buyer, seller and wallet must share a country; buyers only see their country's
 * listings; buying and selling stays closed until a Super Admin opens it; Zambia is unchanged. Test country: Kenya (KES).
 */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.LIPILA_BASE_URL = "https://lipila.test"; process.env.LIPILA_API_KEY = "test-key";
process.env.LIPILA_CALLBACK_URL = "https://example.test/lipila_webhook"; process.env.LIPILA_WEBHOOK_SECRET = "whsec-test";
import { Timestamp } from "firebase-admin/firestore";
import { beforeAll, describe, expect, it } from "vitest";

let db: FirebaseFirestore.Firestore;
let E: typeof import("../src/escrow"); let C: typeof import("../src/country/commerce"); let D: typeof import("../src/discovery");
let P: typeof import("../src/parcels"); let RT: typeof import("../src/country/routing");
const T = Date.now() % 1_000_000;
const ke = { buyer: `ke_b_${T}`, seller: `ke_s_${T}`, listing: `ke_l_${T}`, zmListing: `ke_zl_${T}`, badListing: `ke_bad_${T}` };
const zm = { buyer: `zm_b_${T}`, seller: `zm_s_${T}`, listing: `zm_l_${T}` };
const kenyan = (k: number) => `+2547${String(T * 10 + k).padStart(8, "0").slice(-8)}`;
let lipila: string[] = [];
const call = <X = any>(fn: unknown, data: unknown, uid: string, role = "BUYER"): Promise<X> => (fn as any).run({ data, auth: { uid, token: { role } }, rawRequest: { ip: "1.2.3.4", headers: {} } });
const sa = (fn: unknown, data: unknown) => (fn as any).run({ data, auth: { uid: "sa", token: { admin: "super_admin", email: "sa@test" } }, rawRequest: { ip: "1.2.3.4", headers: {} } });
const errOf = async (p: Promise<unknown>) => { try { await p; return null; } catch (e: any) { return { code: e.code, message: String(e.message), details: e.details }; } };
const DROP = { lat: -1.29, lng: 36.82 };
const order = (listingId: string, wallet: string) => ({ items: [{ listingId, qty: 2 }], walletMsisdn: wallet, dropoff: "Westlands", dropoffGeo: DROP });
const commerce = (o: Record<string, unknown> = {}) => ({ code: "KE", enabled: true, deliveryBaseMinor: 15_000, deliveryPerKmMinor: 2_500, deliveryMinMinor: 20_000,
  sellerPlatformFeeMinor: 5_000, minOrderMinor: 0, reason: "Kenya launch prices", confirmProductionChange: true, ...o });

beforeAll(async () => {
  db = (await import("../src/config")).db;
  E = await import("../src/escrow"); C = await import("../src/country/commerce"); D = await import("../src/discovery");
  P = await import("../src/parcels"); RT = await import("../src/country/routing");
  const L = await import("../src/lipila");
  L._setLipilaTransport((async (url: any) => { lipila.push(String(url)); return new Response(JSON.stringify({ status: "Pending", identifier: "LIP-C" }), { status: 200 }); }) as typeof fetch, async () => undefined);
  await db.doc("countries/KE").set({ name: "Kenya", code: "KE", currency: "KES", precision: 2, callingCode: "254", timezone: "Africa/Nairobi", language: "en",
    operatingStatus: "pilot", signupOpen: true, tax: { mode: "none" } }, { merge: true });
  await db.doc("countryCommerce/KE").delete();
  RT.clearCountryCache();
  const now = Timestamp.now();
  await db.doc(`users/${ke.buyer}`).set({ role: "BUYER", fullName: "Wanjiru", msisdn: kenyan(1), countryCode: "KE", currency: "KES", accountStatus: "ACTIVE" });
  await db.doc(`users/${ke.seller}`).set({ role: "SELLER", storeName: "Nairobi Greens", msisdn: kenyan(2), countryCode: "KE", currency: "KES", accountStatus: "ACTIVE" });
  await db.doc(`users/${zm.buyer}`).set({ role: "BUYER", fullName: "Mwila", msisdn: "+260971400001", accountStatus: "ACTIVE" });
  await db.doc(`users/${zm.seller}`).set({ role: "SELLER", storeName: "Lusaka Shop", msisdn: "+260971400002", accountStatus: "ACTIVE" });
  const live = { status: "live", stock: 50, publishedAt: now };
  await db.doc(`listings/${ke.listing}`).set({ sellerUid: ke.seller, title: `Sukuma wiki ${T}`, priceNgwee: 12_000, countryCode: "KE", currency: "KES", ...live });
  await db.doc(`listings/${ke.badListing}`).set({ sellerUid: ke.seller, title: `Old kwacha price ${T}`, priceNgwee: 500, ...live }); // pre-feature listing: no currency (= ZMW)
  await db.doc(`listings/${zm.listing}`).set({ sellerUid: zm.seller, title: `Chitenge ${T}`, priceNgwee: 12_000, ...live });
});

describe("buying and selling outside Zambia", () => {
  it("is closed until a Super Admin sets and opens the country's prices", async () => {
    const e = await errOf(call(E.order_quote, order(ke.listing, kenyan(1)), ke.buyer));
    expect(e).toMatchObject({ code: "failed-precondition", message: "Buying and selling in Kenya isn't open yet." });
  });
  it("prices are validated, in the country's currency, and opening them needs the production confirmation", async () => {
    expect((await errOf(sa(C.admin_countryCommerce_save, commerce({ deliveryBaseMinor: -1 }))))?.message).toMatch(/deliveryBaseMinor/);
    expect((await errOf(sa(C.admin_countryCommerce_save, commerce({ riderPlatformFeePct: 60 }))))?.message).toMatch(/between 0 and 30/);
    expect((await errOf(sa(C.admin_countryCommerce_save, commerce({ confirmProductionChange: false }))))?.message).toMatch(/Confirm the production change/);
    expect((await errOf(sa(C.admin_countryCommerce_save, { ...commerce(), code: "ZM" })))?.message).toMatch(/Fees & config/);
    expect((await errOf(call(C.admin_countryCommerce_save, commerce(), ke.buyer)))?.code).toBe("permission-denied");
    await sa(C.admin_countryCommerce_save, commerce());
    const saved = (await db.doc("countryCommerce/KE").get()).data()!;
    expect(saved).toMatchObject({ currency: "KES", enabled: true, riderPlatformFeePct: 8, socialFundPct: 5 });
    const log = await db.collection("auditLogs").where("action", "==", "country.commerce_save").where("target", "==", "countryCommerce/KE").get();
    expect(log.size).toBeGreaterThan(0);
  });
  it("quotes in KES with Kenya's own delivery fee (no Zambian tariff, no pickup SMS)", async () => {
    const q = await call(E.order_quote, { ...order(ke.listing, kenyan(1)), pickupSms: true }, ke.buyer);
    // 6 km fallback distance: max(15,000 + 6 × 2,500, 20,000) = 30,000 cents = KES 300
    expect(q).toMatchObject({ currency: "KES", countryCode: "KE", goodsNgwee: 24_000, deliveryNgwee: 30_000, pickupSmsFeeNgwee: 0, localExtras: false, vehicleOptions: [] });
  });
  it("creates the order in KES, sends the prompt through Kenya's route only, never Zambian Lipila", async () => {
    lipila = [];
    const r = await call(E.order_create, order(ke.listing, kenyan(1)), ke.buyer);
    expect(r.currency).toBe("KES");
    const o = (await db.doc(`orders/${r.orderId}`).get()).data()!;
    expect(o).toMatchObject({ countryCode: "KE", currency: "KES", goodsNgwee: 24_000, deliveryNgwee: 30_000, totalNgwee: 54_000 });
    expect(o.feeSnapshot).toMatchObject({ flatPlatformFeeKwacha: 50, deliveryBaseFee: 150, riderPlatformFeePct: 8 });
    // Kenya has no payment gateway configured in this test: the prompt is refused, not sent to Lipila.
    expect(o.paymentStatus).toBe("FAILED");
    expect(lipila).toHaveLength(0);
  });
  it("refuses a Zambian wallet for a Kenyan order, and a cross-border order", async () => {
    expect((await errOf(call(E.order_create, order(ke.listing, "+260971400001"), ke.buyer)))?.message).toBe("Pay with a mobile money number from Kenya.");
    expect((await errOf(call(E.order_quote, order(ke.listing, "+260971400001"), zm.buyer)))?.message).toBe("This seller is in Kenya. Orders across borders aren't available yet.");
    expect((await errOf(call(E.order_quote, order(zm.listing, kenyan(1)), ke.buyer)))?.message).toBe("This seller is in Zambia. Orders across borders aren't available yet.");
  });
  it("refuses a listing still priced in kwacha in a Kenyan shop, and the minimum order", async () => {
    expect((await errOf(call(E.order_quote, order(ke.badListing, kenyan(1)), ke.buyer)))?.message).toMatch(/another currency/);
    await sa(C.admin_countryCommerce_save, commerce({ minOrderMinor: 100_000 }));
    expect((await errOf(call(E.order_create, order(ke.listing, kenyan(1)), ke.buyer)))?.message).toBe("The minimum order is KES 1,000.00.");
    await sa(C.admin_countryCommerce_save, commerce());
  });
  it("closes again when the country is suspended", async () => {
    await db.doc("countries/KE").set({ operatingStatus: "suspended" }, { merge: true });
    expect((await errOf(call(E.order_quote, order(ke.listing, kenyan(1)), ke.buyer)))?.message).toMatch(/isn't open yet/);
    await db.doc("countries/KE").set({ operatingStatus: "pilot" }, { merge: true });
  });
  it("buyers only see listings from their own country", async () => {
    const titles = async (uid: string) => ((await call<any>(D.search_listings, { q: "" }, uid)).results as any[]).map((x) => x.id);
    const keSees = await titles(ke.buyer), zmSees = await titles(zm.buyer);
    expect(keSees).toContain(ke.listing); expect(keSees).not.toContain(zm.listing);
    expect(zmSees).toContain(zm.listing); expect(zmSees).not.toContain(ke.listing);
  });
  it("parcels are closed in a country until a Super Admin opens them", async () => {
    expect((await errOf(call(P.parcel_quote, { pickup: {}, dropoff: {} }, ke.buyer)))?.message).toBe("Parcel delivery in Kenya isn't open yet.");
  });
  it("once opened, parcels quote in KES inside Kenya's service cities only", async () => {
    const LA = await import("../src/country/localAdmin"), L = await import("../src/country/local"), G = await import("../src/geozones/store");
    await db.doc(`geoProvinces/ke-nairobi-${T}`).set({ name: "Nairobi", countryCode: "KE", isActive: true, centroid: DROP });
    await db.doc(`geoCities/ke-nairobi-${T}`).set({ provinceId: `ke-nairobi-${T}`, name: "Nairobi", centroid: DROP, radiusM: 30_000, isActive: true });
    await G.geoData(true);
    const prices = { code: "KE", enabled: true, baseMinor: 10_000, perKmMinor: 2_000, minMinor: 15_000, reason: "Kenya parcels pilot" };
    expect((await errOf(sa(LA.admin_countryParcels_save, prices)))?.message).toMatch(/Confirm the production change/);
    await sa(LA.admin_countryParcels_save, { ...prices, confirmProductionChange: true });
    L._clearLocalCache();
    const near = { lat: DROP.lat + 0.01, lng: DROP.lng + 0.01, label: "Kilimani" };
    const q = await call(P.parcel_quote, { pickup: { ...DROP, label: "Westlands" }, dropoff: near, weightBand: "0-2" }, ke.buyer);
    expect(q).toMatchObject({ currency: "KES", countryCode: "KE", cityName: "Nairobi" });
    expect(q.deliveryFeeNgwee).toBeGreaterThanOrEqual(15_000);
    expect(q.pickupSmsAvailableFeeNgwee).toBeNull(); // pickup SMS is a separate extra, still off
    const far = { lat: -4.04, lng: 39.67, label: "Mombasa" };
    expect((await errOf(call(P.parcel_quote, { pickup: { ...DROP, label: "Westlands" }, dropoff: far }, ke.buyer)))?.message).toMatch(/outside the cities we serve in Kenya/);
    await sa(LA.admin_countryParcels_save, { ...prices, enabled: false, confirmProductionChange: true });
    await db.doc(`geoCities/ke-nairobi-${T}`).delete(); await db.doc(`geoProvinces/ke-nairobi-${T}`).delete();
    L._clearLocalCache(); await G.geoData(true);
  });
  it("Zambia is unchanged: kwacha, platform config, pickup SMS still offered", async () => {
    const q = await call(E.order_quote, order(zm.listing, "+260971400001"), zm.buyer);
    expect(q).toMatchObject({ currency: "ZMW", countryCode: "ZM", goodsNgwee: 24_000, localExtras: true });
    expect(q.pickupSmsAvailableFeeNgwee).toBeGreaterThanOrEqual(0);
  });
});
