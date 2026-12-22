/**
 * Selo Escrow links on the emulator: a person without SeloNaChipa opens a shared product, confirms their number with
 * an SMS code, gets a light buyer profile and buys through the same order_quote / order_create the app uses (mobile
 * money, escrow); full accounts must use their PIN; other roles are refused; the app sign-up later claims the profile.
 */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.LIPILA_BASE_URL = "https://lipila.test";
process.env.LIPILA_API_KEY = "test-key";
process.env.LIPILA_CALLBACK_URL = "https://example.test/lipila_webhook";
process.env.LIPILA_WEBHOOK_SECRET = "whsec-test";
import { createHash, randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { Timestamp } from "firebase-admin/firestore";

vi.mock("firebase-admin/messaging", () => ({ getMessaging: () => ({ send: async () => "x", sendEachForMulticast: async () => ({ responses: [] }) }) }));
vi.mock("firebase-admin/database", () => ({ getDatabase: () => ({ ref: () => ({ set: async () => undefined, remove: async () => undefined }) }) }));
vi.mock("firebase-admin/auth", () => ({ getAuth: () => ({ createCustomToken: async (uid: string, c: any) => `tok:${uid}:${c?.role}`, getUser: async () => { throw Object.assign(new Error("nf"), { code: "auth/user-not-found" }); },
  createUser: async () => ({}), updateUser: async () => ({}), setCustomUserClaims: async () => undefined }) }));

let db: FirebaseFirestore.Firestore;
let X: typeof import("../src/escrowLinks"); let E: typeof import("../src/escrow"); let O: typeof import("../src/beem/otp.controller");
const T = Date.now().toString(36);
const n = (k: number) => `+2609713${String(Date.now() % 10000).padStart(4, "0")}${k}`.slice(0, 13);
const guest = n(1), full = n(2), sellerNum = n(3);
const seller = `elSeller_${T}`, listing = `lst_el_${T}`, fullUid = `elFull_${T}`;
const call = <X = any>(fn: unknown, req: unknown): Promise<X> => (fn as any).run(req);
const anon = (data: Record<string, unknown>) => ({ data, rawRequest: { headers: {} } });
const errOf = async (p: Promise<unknown>) => { try { await p; return null; } catch (e: any) { return { code: e.code, message: String(e.message) }; } };
/** As if the SMS code was right: the verified pass the OTP service writes. */
async function verified(msisdn: string) {
  const t = randomBytes(16).toString("hex");
  await db.doc(`otp/${msisdn}`).set({ verified: true, tokenHash: createHash("sha256").update(t).digest("hex"), tokenExpiresAt: Timestamp.fromMillis(Date.now() + 3_600_000), appContext: "checkout" });
  return t;
}

beforeAll(async () => {
  db = (await import("../src/config")).db;
  X = await import("../src/escrowLinks"); E = await import("../src/escrow"); O = await import("../src/beem/otp.controller");
  const L = await import("../src/lipila");
  L._setLipilaTransport((async () => new Response(JSON.stringify({ status: "Pending", identifier: "LIP-E" }), { status: 200 })) as typeof fetch, async () => undefined);
  await db.doc(`users/${seller}`).set({ role: "SELLER", fullName: "Shop", storeName: "Escrow Shop", msisdn: sellerNum, accountStatus: "ACTIVE", geo: { lat: -15.4167, lng: 28.2833 } });
  await db.doc(`msisdnIndex/${sellerNum}`).set({ uid: seller, role: "SELLER" });
  await db.doc(`users/${fullUid}`).set({ role: "BUYER", fullName: "Full Buyer", msisdn: full, accountStatus: "ACTIVE" });
  await db.doc(`msisdnIndex/${full}`).set({ uid: fullUid, role: "BUYER" });
  await db.doc(`listings/${listing}`).set({ sellerUid: seller, sellerName: "Escrow Shop", title: "Linen shirt", description: "Breathable shirt", priceNgwee: 25_000, discountPct: 10,
    status: "live", stock: 9, stockTracked: true, category: "Fashion", district: "Lusaka", province: "Lusaka", photoUrls: ["https://res.cloudinary.com/x/a.jpg", "file:///local.jpg"], mediaType: "photo",
    variants: [{ id: "white_alpha_m", colour: "White", sizeSystem: "alpha", size: "M", sku: "SECRET-SKU", stock: 3 }, { id: "white_alpha_l", colour: "White", sizeSystem: "alpha", size: "L", sku: "S2", stock: 0 }],
    variantSizes: ["M"], variantColours: ["White"], hasVariants: true });
});

describe("Selo Escrow links", () => {
  it("the shared product shows photos, description, offer price, sizes and colours in stock, location — never SKUs or exact stock", async () => {
    const p = await call(X.escrow_listing, anon({ listingId: listing }));
    expect(p).toMatchObject({ title: "Linen shirt", description: "Breathable shirt", priceNgwee: 25_000, offerNgwee: 22_500, location: "Lusaka, Lusaka", sizes: ["M"], colours: ["White"] });
    expect(p.photoUrls).toEqual(["https://res.cloudinary.com/x/a.jpg"]);
    expect(p.variants).toEqual([expect.objectContaining({ id: "white_alpha_m", inStock: true, few: true }), expect.objectContaining({ id: "white_alpha_l", inStock: false })]);
    expect(JSON.stringify(p)).not.toContain("SECRET-SKU");
    await db.doc(`listings/${listing}_gone`).set({ sellerUid: seller, title: "Gone", status: "sold", priceNgwee: 1 });
    expect((await errOf(call(X.escrow_listing, anon({ listingId: `${listing}_gone` }))))?.code).toBe("not-found");
  });

  it("the checkout SMS code is refused for numbers with a full account (they use their PIN instead)", async () => {
    const r = await O.requestOtp(full, "checkout", { ip: null, userAgent: null, uid: null });
    expect(r).toMatchObject({ success: false, reason: "has_account" });
  });

  it("no account: SMS-verified number → light buyer profile → order through order_create with escrow and mobile money", async () => {
    expect((await errOf(call(X.escrow_guestSession, anon({ msisdn: guest, otpToken: "x".repeat(32), name: "Mutale" }))))?.code).toBe("permission-denied");
    const s = await call(X.escrow_guestSession, anon({ msisdn: guest, otpToken: await verified(guest), name: "Mutale Banda" }));
    expect(s.token).toMatch(/:BUYER$/);
    const u = (await db.doc(`users/${s.uid}`).get()).data()!;
    expect(u).toMatchObject({ role: "BUYER", lite: true, createdVia: "escrow_link", msisdnVerified: true, fullName: "Mutale Banda", countryCode: "ZM" });
    expect((await db.doc(`msisdnIndex/${guest}`).get()).data()).toMatchObject({ uid: s.uid, lite: true });
    // the token is one-time
    expect((await errOf(call(X.escrow_guestSession, anon({ msisdn: guest, otpToken: "y".repeat(32) }))))?.code).toBe("permission-denied");
    const as = (data: Record<string, unknown>) => ({ data, auth: { uid: s.uid, token: { role: "BUYER" } }, rawRequest: {} });
    const base = { items: [{ listingId: listing, qty: 1, variantId: "white_alpha_m" }], walletMsisdn: guest, dropoff: "Woodlands, Lusaka", dropoffGeo: { lat: -15.44, lng: 28.32 } };
    const q = await call(E.order_quote, as(base));
    expect(q.goodsNgwee).toBe(22_500);
    const sh = `elshare${T}`;
    await db.doc(`shareLinks/${sh}`).set({ listingId: listing, sharerUid: seller, sellerUid: seller, clicks: 0, orders: 0 });
    const { orderId } = await call(E.order_create, as({ ...base, expectedDeliveryNgwee: q.deliveryNgwee, shareId: sh }));
    const o = (await db.doc(`orders/${orderId}`).get()).data()!;
    expect(o).toMatchObject({ buyerUid: s.uid, sellerUid: seller, goodsNgwee: 22_500 });
    expect(o.lipilaCollectionRef).toBeTruthy(); // the mobile money prompt went to the buyer's wallet; money is held until delivery
    expect(o.items[0]).toMatchObject({ variantId: "white_alpha_m" });
    expect((await db.doc(`shareLinks/${sh}`).get()).get("orders")).toBe(1);
    // the same light profile can come back with a new SMS code
    const again = await call(X.escrow_guestSession, anon({ msisdn: guest, otpToken: await verified(guest) }));
    expect(again.uid).toBe(s.uid);
  });

  it("a full buyer account is asked for its PIN; seller numbers are refused", async () => {
    expect(await call(X.escrow_guestSession, anon({ msisdn: full, otpToken: await verified(full) }))).toEqual({ needsPin: true });
    expect((await errOf(call(X.escrow_guestSession, anon({ msisdn: sellerNum, otpToken: await verified(sellerNum) }))))?.message).toMatch(/Open the SeloNaChipa app/);
  });

  it("the app's PIN login explains a light profile, and sign-up's SMS code is allowed for it", async () => {
    const A = await import("../src/auth");
    expect((await errOf(call(A.auth_loginWithPin, anon({ msisdn: guest, pin: "1357" }))))?.message).toMatch(/Sign up and use this number/);
    const r = await O.requestOtp(guest, "signup", { ip: null, userAgent: null, uid: null });
    expect((r as any).reason).not.toBe("exists");
  });

  it("the shared link page shows the photos, sizes and colours in stock, location, escrow note and the no-app checkout", async () => {
    const D = await import("../src/discovery");
    let html = "";
    const res: any = { set() { return res; }, status() { return res; }, send(b: string) { html = b; return res; } };
    await (D.listing_preview as any)({ path: `/l/${listing}`, query: { buy: "1", s: "elshareX1" }, headers: {} }, res);
    expect(html).toContain("https://res.cloudinary.com/x/a.jpg");
    expect(html).not.toContain("file:///local.jpg");
    expect(html).toMatch(/Sizes in stock:.*>M</);
    expect(html).not.toMatch(/>L<\/span>/); // L is sold out
    expect(html).toMatch(/Colours:.*>White</);
    expect(html).toContain("Lusaka, Lusaka");
    expect(html).toContain("Selo Escrow");
    expect(html).toContain(`/buy/${listing}?s=elshareX1`);
    expect(html).toContain("K 225.00"); // 10% off K250
  });
});
