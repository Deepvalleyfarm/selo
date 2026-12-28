/**
 * Property photos from upload to every place they're shown, with a default bucket named like production's
 * (<project>.firebasestorage.app). Each address must open the real file, not just look right.
 */
process.env.DELIVERY_CODE_SECRET = process.env.DELIVERY_CODE_SECRET || "test-delivery-code-secret-0123456789";
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.LIPILA_BASE_URL = "https://lipila.test";
process.env.LIPILA_API_KEY = "test-key";
process.env.LIPILA_CALLBACK_URL = "https://example.test/lipila_webhook";
process.env.LIPILA_WEBHOOK_SECRET = "whsec-test";
process.env.SELO_SMS_SINK = "1";
process.env.FIREBASE_STORAGE_EMULATOR_HOST = process.env.FIREBASE_STORAGE_EMULATOR_HOST || "127.0.0.1:9199";
const BUCKET = `${process.env.GCLOUD_PROJECT}.firebasestorage.app`;
process.env.FIREBASE_CONFIG = JSON.stringify({ projectId: process.env.GCLOUD_PROJECT, storageBucket: BUCKET });
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("firebase-admin/messaging", () => ({ getMessaging: () => ({ send: async () => "x", sendEachForMulticast: async () => ({ responses: [] }) }) }));

let db: FirebaseFirestore.Firestore;
let S: typeof import("../src/realestate/seller");
let L: typeof import("../src/realestate/listings");
let D: typeof import("../src/realestate/deals");
let AD: typeof import("../src/realestate/admin");
let MK: typeof import("../src/discover/market");
let E: typeof import("../src/escrow");
const T = Date.now().toString(36);
const SELLER = `rep_seller_${T}`, BUYER = `rep_buyer_${T}`;
const call = <X = any>(fn: unknown, req: unknown): Promise<X> => (fn as any).run(req);
const admin = (role: string, data: Record<string, unknown> = {}) => ({ data, auth: { uid: `${role}-${T}`, token: { admin: role, email: `${role}@test` } }, rawRequest: { ip: "10.0.0.1", headers: {} } });
const as = (uid: string, role: string, data: Record<string, unknown> = {}) => ({ data, auth: { uid, token: { role } }, rawRequest: { ip: "10.0.0.2", headers: {} } });
const seller = (data: Record<string, unknown> = {}) => as(SELLER, "SELLER", data);
const buyer = (data: Record<string, unknown> = {}) => as(BUYER, "BUYER", data);
const mine = async (id: string) => (await call(L.re_myListings, seller())).listings.find((x: any) => x.id === id);

async function upload(count: number) {
  const { getStorage } = await import("firebase-admin/storage");
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    const p = `listing-uploads/${SELLER}/ph${T}${Math.random().toString(36).slice(2, 7)}/${i}.jpg`;
    await getStorage().bucket().file(p).save(Buffer.from(`jpeg-${p}`), { contentType: "image/jpeg" });
    out.push(p);
  }
  return out;
}
/** Opens the address the way a phone does (no sign-in), against the storage emulator. */
async function opens(url: unknown) {
  expect(String(url)).toContain(`/v0/b/${BUCKET}/o/listing-media%2F`);
  const r = await fetch(String(url).replace("https://firebasestorage.googleapis.com", `http://${process.env.FIREBASE_STORAGE_EMULATOR_HOST}`));
  expect(r.status, String(url)).toBe(200);
  expect(await r.text()).toContain("jpeg-");
}
const details = { purpose: "SALE", category: "RESIDENTIAL", title: `Family home ${T} in Kabulonga`, description: "A bright three bedroom family home with a garden, borehole and solar backup, close to schools and shops.",
  specs: { bedrooms: 3, bathrooms: 2, floorArea: { value: 240, unit: "m2" } }, facilities: ["Garden"], priceMinor: 30_000_000, town: "Lusaka", suburb: "Kabulonga", province: "Lusaka",
  exactAddress: "Plot 99", gps: { lat: -15.41, lng: 28.33 }, approximate: true, interest: "OWNER", acceptOffers: true };

beforeAll(async () => {
  db = (await import("../src/config")).db;
  [S, L, D, AD, MK, E] = await Promise.all([import("../src/realestate/seller"), import("../src/realestate/listings"), import("../src/realestate/deals"), import("../src/realestate/admin"), import("../src/discover/market"), import("../src/escrow")]);
  vi.stubGlobal("fetch", ((real) => async (u: any, init?: any) => String(u).startsWith("https://lipila.test") ? new Response(JSON.stringify({ status: "Pending" }), { status: 200 }) : real(u, init))(globalThis.fetch));
  await db.doc("reConfig/main").set({ countries: { ZM: { enabled: true } } }, { merge: true });
  await db.doc(`users/${SELLER}`).set({ fullName: "Mutale Phiri", msisdn: "+260971110001", role: "SELLER", accountStatus: "ACTIVE", countryCode: "ZM", currency: "ZMW", sellerType: "GENERAL" });
  await db.doc(`users/${BUYER}`).set({ fullName: "Chanda Mwale", msisdn: "+260971110002", role: "BUYER", accountStatus: "ACTIVE", countryCode: "ZM", currency: "ZMW" });
  await call(S.re_sellerSave, seller({ kinds: ["OWNER"], legalName: "Mutale Phiri", idNumber: "112345/10/1", address: "Plot 5, Kabulonga", town: "Lusaka", payoutMsisdn: "0971234567", docs: { id: `kyc/${SELLER}/nrc.jpg` } }));
  await call(S.re_sellerSubmit, seller());
  await call(AD.admin_re_sellerDecide, admin("compliance", { uid: SELLER, action: "approve", docStatus: { id: "VERIFIED" } }));
}, 60_000);
afterAll(async () => { vi.unstubAllGlobals(); await db.doc("reConfig/main").delete(); });

describe("property photos are seen", () => {
  let id = "";
  it("in the draft as soon as they're added, with nothing else sent and nothing else lost", async () => {
    id = (await call(L.re_listingSave, seller({ purpose: "SALE", category: "RESIDENTIAL", title: details.title }))).id;
    expect(await mine(id)).toMatchObject({ photoCount: 0, coverUrl: null });
    const up = await upload(2);
    await call(L.re_listingSave, seller({ id, photos: up.map((path) => ({ path })) }));
    // A retry of the same upload doesn't add the photos again.
    await call(L.re_listingSave, seller({ id, photos: up.map((path) => ({ path })) }));
    const c = await mine(id);
    expect(c).toMatchObject({ title: details.title, status: "DRAFT", photoCount: 2 });
    for (const u of c.photos) await opens(u);
    expect(c.coverUrl).toBe(c.photos[0]);
  });
  it("through review, and in every place once live", async () => {
    await call(L.re_listingSave, seller({ id, ...details }));
    await call(L.re_listingSubmit, seller({ id }));
    await opens((await mine(id)).coverUrl);
    const ch = await call(S.re_chargePay, seller({ listingId: id, msisdn: "0971234567" }));
    if (ch.ref) await E.processLipilaEvent(ch.ref, "Successful", "ok", {});
    for (const u of (await call(AD.admin_re_listing, admin("moderator", { id }))).card.photos) await opens(u);
    await call(AD.admin_re_moderate, admin("moderator", { id, action: "approve" }));
    const has = (rows: any[]) => rows.find((x) => x.id === id);
    await opens((await mine(id)).coverUrl);
    // Other suites leave live listings behind: page through until this one comes up.
    const find = async (page: (i: number) => Promise<any[]>) => { for (let i = 0; i < 40; i++) { const rows = await page(i); if (!rows.length) break; const x = has(rows); if (x) return x; } throw new Error("not in the results"); };
    await opens((await find(async (i) => (await call(L.re_feed, buyer({ cursor: i * 10 }))).items)).coverUrl);
    await opens((await find(async (page) => (await call(L.re_search, buyer({ page }))).listings)).coverUrl);
    const det = await call(L.re_listing, buyer({ id }));
    expect(det.media.photos).toHaveLength(2);
    for (const p of det.media.photos) await opens(p.url);
    const seen: string[] = [];
    await opens((await find(async () => { const { items } = await call(MK.market_feed, buyer({ exclude: seen })); seen.push(...items.map((x: any) => x.key)); return items; })).photos[0]);
  });
  it("on enquiries and offers saved earlier with the wrong bucket", async () => {
    const good = (await mine(id)).coverUrl as string;
    const wrong = good.replace(BUCKET, `${process.env.GCLOUD_PROJECT}.appspot.com`);
    const { threadId } = await call(L.re_message, buyer({ listingId: id, text: "Is it still available?" }));
    const offer = await call(D.re_offer, buyer({ listingId: id, amountMinor: 29_000_000, validityHours: 24 }));
    const offerId = offer.id ?? offer.offerId;
    await db.doc(`propertyThreads/${threadId}`).update({ coverUrl: wrong });
    await db.doc(`propertyOffers/${offerId}`).update({ coverUrl: wrong });
    expect((await call(L.re_thread, buyer({ threadId }))).thread.coverUrl).toBe(good);
    expect((await call(L.re_threads, buyer({}))).threads[0].coverUrl).toBe(good);
    expect((await call(D.re_myDeals, buyer({}))).offers[0].coverUrl).toBe(good);
  });
  it("on listings saved under the older key, and editing one keeps its photos", async () => {
    const cur = (await db.doc(`properties/${id}`).get()).data()!;
    const old = db.collection("properties").doc();
    await old.set({ ...cur, title: "Older listing", media: { videoPath: null }, "media.photos": cur.media.photos });
    const c = await mine(old.id);
    expect(c.photoCount).toBe(2);
    await opens(c.coverUrl);
    // The app fills its photo step from raw.media.photos and sends that list back on save.
    expect(c.raw.media.photos.map((p: any) => p.path)).toEqual(cur.media.photos.map((p: any) => p.path));
    expect((await call(L.re_listing, buyer({ id: old.id }))).media.photos).toHaveLength(2);
    await call(L.re_listingSave, seller({ id: old.id, photos: c.raw.media.photos.map((p: any) => ({ path: p.path })) }));
    const after = (await old.get()).data()!;
    expect(after.media.photos).toHaveLength(2);
    expect("media.photos" in after).toBe(false);
  });
});
