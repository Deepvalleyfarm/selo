/**
 * Fashion Creation Studio (Phase 3) on the emulator: the real callables, with the AI model and the image upload
 * stubbed (no network here). Checks the switch, ownership, invented-fact removal, "please confirm" for brand and
 * material, seller approval before anything changes, originals kept, usage log and the daily limit.
 */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.CLOUDINARY_URL = "cloudinary://123:secret@democloud";
process.env.GEMINI_API_KEY = "test";
import { beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("../src/gemini", () => ({ generate: vi.fn(async () => ({ text: JSON.stringify({
  department: "clothing", productType: "Dresses", audience: "women", title: "Authentic Designer Floral Summer Dress",
  description: "Discover effortless elegance with this floral summer dress. Made from 100% silk. Perfect for outings and weddings.",
  features: ["Puff sleeves", "Genuine silk lining"], colours: ["Red", "White"], patterns: ["floral"], style: ["casual"], occasion: ["holidays"],
  keywords: ["floral dress"], tags: ["summer"], whatsapp: "New floral dress 🌸", facebook: "Fresh for summer.", tiktok: "Summer ready", hashtags: ["Lusaka"],
  brandSeen: "Zara", materialGuess: "Silk" }) })) }));
vi.mock("../src/studio/providers", async (orig) => ({ ...(await orig<any>()), cloudinaryUpload: vi.fn(async () => ({ public_id: "x" })) }));

let db: FirebaseFirestore.Firestore;
let A: typeof import("../src/fashion/ai"), F: typeof import("../src/fashion");
const T = Date.now().toString(36);
const call = (fn: unknown, req: unknown) => (fn as any).run(req);
const as = (uid: string, data: Record<string, unknown>, role = "SELLER") => ({ data, auth: { uid, token: { role } }, rawRequest: {} });
const seller = `fa-seller-${T}`, other = `fa-other-${T}`;
let listing = "";

beforeAll(async () => {
  db = (await import("../src/config")).db;
  A = await import("../src/fashion/ai"); F = await import("../src/fashion");
  await db.doc(`users/${seller}`).set({ role: "SELLER", storeName: "Style Hub" });
  listing = (await db.collection("listings").add({ sellerUid: seller, title: "dress", category: "Fashion", priceNgwee: 25_000, status: "live",
    photoUrls: [], thumbUrl: null })).id;
  // A photo the seller uploaded to their Fashion Studio folder (storage emulator not needed: bytes come from the stubbed fetch path).
  globalThis.fetch = vi.fn(async () => new Response(new Uint8Array([255, 216, 255, 0]), { status: 200 })) as any;
});

const photo = "https://firebasestorage.googleapis.com/v0/b/demo-selo.appspot.com/o/listings%2Fdress.jpg?alt=media";

describe("Fashion Creation Studio", () => {
  it("is off until the Fashion switch is on", async () => {
    await db.doc("platformConfig/fashion").set({ enabled: false });
    await expect(call(A.fashion_analyze, as(seller, { listingId: listing, photos: [photo] }))).rejects.toThrow(/isn't switched on/);
    await db.doc("platformConfig/fashion").set({ enabled: true, aiDailyLimit: 3 });
  });
  it("only the listing's seller can use it; only our own storage is read", async () => {
    await expect(call(A.fashion_analyze, as(other, { listingId: listing, photos: [photo] }))).rejects.toThrow(/not found/i);
    await expect(call(A.fashion_analyze, as(seller, { listingId: listing, photos: ["https://evil.example/x.jpg"] }))).rejects.toThrow(/Use photos from this listing/);
  });
  it("drafts the advert from the photos without invented facts; brand and material need confirming; nothing is saved yet", async () => {
    const r = await call(A.fashion_analyze, as(seller, { listingId: listing, photos: [photo], audience: "women", instruction: "premium advert with 15% off" }));
    expect(r.draft.title).toBe("Floral Summer Dress");
    expect(r.draft.description).toBe("Discover effortless elegance with this floral summer dress. Perfect for outings and weddings.");
    expect(r.draft.features).toEqual(["Puff sleeves"]);
    expect(r.draft.suggestions).toEqual({ brand: "Zara", material: "Silk" });
    expect(r.draft.removed).toEqual(expect.arrayContaining(["authentic", "designer", "100% silk", "genuine silk"]));
    expect((await db.doc(`listings/${listing}`).get()).get("title")).toBe("dress"); // seller approval needed
    const runs = await db.collection("fashionAiRuns").where("uid", "==", seller).where("kind", "==", "analyse").get();
    expect(runs.docs.some((d) => d.get("ok") === true)).toBe(true);
  });
  it("catalogue versions are made from the original, which is kept", async () => {
    const r = await call(A.fashion_enhance, as(seller, { listingId: listing, photo }));
    expect(r.original).toBe(photo);
    expect(r.variants.map((v: any) => v.id)).toEqual(["catalogue_white", "studio_grey", "square_white", "sharpened"]);
    expect(r.variants[0].url).toMatch(new RegExp(`^https://res.cloudinary.com/democloud/image/upload/.*/selo/fashion/${seller}/`));
  });
  it("the daily limit applies", async () => {
    // Failed tries are given back, so the day is filled up here.
    await db.doc(`adgenUsage/fashion_${seller}_${new Date().toISOString().slice(0, 10)}`).set({ n: 3 }, { merge: true });
    await expect(call(A.fashion_enhance, as(seller, { listingId: listing, photo }))).rejects.toThrow(/3 times today/);
  });
  it("Apply saves the seller-approved text; brand/material only when confirmed; the enhanced photo leads and originals are kept", async () => {
    await db.doc(`listings/${listing}`).update({ photoUrls: [photo], thumbUrl: photo });
    const main = `https://res.cloudinary.com/democloud/image/upload/e_background_removal/b_white,c_pad,w_1080,h_1350/e_sharpen:50/q_auto,f_jpg/selo/fashion/${seller}/abc`;
    await expect(call(A.fashion_applyDetails, as(seller, { listingId: listing, title: "x", mainPhotoUrl: "https://res.cloudinary.com/democloud/image/upload/selo/fashion/someoneelse/abc" }))).rejects.toThrow(/made in the Fashion Studio/);
    await call(A.fashion_applyDetails, as(seller, { listingId: listing, title: "Elegant Women's Floral Summer Dress", description: "Discover effortless elegance.", tags: ["Floral", "#summer"],
      fashion: { audience: "women", department: "clothing", productType: "Dresses", brand: "Zara", material: "Silk" }, brandConfirmed: false, materialConfirmed: true, mainPhotoUrl: main }));
    const l = (await db.doc(`listings/${listing}`).get()).data()!;
    expect(l).toMatchObject({ title: "Elegant Women's Floral Summer Dress", tags: ["floral", "summer"], category: "Fashion", thumbUrl: main, originalPhotoUrls: [photo], aiEnhanced: true });
    expect(l.photoUrls).toEqual([main, photo]);
    expect(l.fashion).toMatchObject({ audience: "women", productType: "Dresses", brand: null, material: "Silk" });
    expect((await db.collection(`listings/${listing}/aiLog`).get()).size).toBe(1);
    await call(A.fashion_applyDetails, as(seller, { listingId: listing, title: "Elegant Women's Floral Summer Dress", restoreOriginals: true }));
    expect((await db.doc(`listings/${listing}`).get()).get("photoUrls")).toEqual([photo]);
    expect(await call(F.fashion_sizeSystems, as(seller, {}))).toMatchObject({ enabled: true });
  });
});
