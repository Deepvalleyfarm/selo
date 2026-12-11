/**
 * Cars & Property discovery feed on the emulator: real listings in vehicles/ and properties/, the per-country switches
 * of both modules, personalisation from feed events, hiding, segments (land), view counts, privacy of the profile,
 * and the Super Admin weights. Uses a test-only country code so other suites' data never mixes in.
 */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("firebase-admin/messaging", () => ({ getMessaging: () => ({ send: async () => "x", sendEachForMulticast: async () => ({ responses: [] }) }) }));

let db: FirebaseFirestore.Firestore;
let M: typeof import("../src/discover/market");
const T = Date.now().toString(36);
const CC = "ZT";
const DAY = 86_400_000;
const call = <X = any>(fn: unknown, req: unknown): Promise<X> => (fn as any).run(req);
const errOf = async (p: Promise<unknown>) => { try { await p; return null; } catch (e: any) { return { code: e.code as string, message: String(e.message) }; } };
const user = (uid: string | null, data: Record<string, unknown> = {}) => ({ data, auth: uid ? { uid, token: { role: "BUYER" } } : undefined, rawRequest: { ip: "10.0.0.3", headers: {} } });
const admin = (role: string, data: Record<string, unknown> = {}) => ({ data, auth: { uid: `${role}-${T}`, token: { admin: role, email: `${role}@test` } }, rawRequest: { ip: "10.0.0.1", headers: {} } });

/** Other suites rewrite the module configs; put this test country back (and drop the caches) before each call. */
async function ensure(on = true) {
  await db.doc("autoConfig/main").set({ countries: { [CC]: { enabled: on, paymentsEnabled: on } } }, { merge: true });
  await db.doc("reConfig/main").set({ countries: { [CC]: { enabled: on, paymentsEnabled: false } } }, { merge: true });
  (await import("../src/auto/store")).clearAutoCache();
  (await import("../src/realestate/store")).clearReCache();
}
const feed = async (uid: string | null, data: Record<string, unknown> = {}) => { await ensure(); return call(M.market_feed, user(uid, { countryCode: CC, ...data })); };

const ids = { cars: [] as string[], homes: [] as string[], land: [] as string[], rent: [] as string[] };
async function seed() {
  const now = Date.now();
  for (let i = 0; i < 6; i++) {
    const id = `mc${i}_${T}`; ids.cars.push(id);
    await db.doc(`vehicles/${id}`).set({ countryCode: CC, status: "AVAILABLE", dealerUid: `dealer${i % 3}_${T}`, dealerName: `Dealer ${i % 3}`, dealerVerified: i % 2 === 0,
      currency: "ZMW", priceMinor: (200_000 + i * 20_000) * 100, negotiable: true, town: i < 3 ? "Ndola" : "Lusaka", province: "Copperbelt",
      specs: { make: "Toyota", model: "Hilux", year: 2018 + i, body: i % 2 ? "Pickup" : "SUV", transmission: "Automatic", fuel: "Diesel", engineCc: 2800, mileageKm: 60_000, drivetrain: "4x4" },
      media: { originals: [{ path: `listing-media/vehicles/${id}/1.jpg`, slot: "FRONT" }, { path: `listing-media/vehicles/${id}/2.jpg`, slot: "REAR" }] },
      publishedAtMs: now - i * DAY, views: 0, saves: 0 });
  }
  const prop = async (kind: keyof typeof ids, i: number, o: Record<string, unknown>) => {
    const id = `mp${kind}${i}_${T}`; ids[kind].push(id);
    await db.doc(`properties/${id}`).set({ countryCode: CC, status: "ACTIVE", sellerUid: `owner${kind}${i % 2}_${T}`, sellerName: "Owner", sellerVerified: true, currency: "ZMW",
      title: `${kind} ${i}`, purpose: "SALE", category: "RESIDENTIAL", priceMinor: 1_500_000 * 100, town: "Lusaka", suburb: "Kabulonga", province: "Lusaka",
      specs: { bedrooms: 3 }, media: { photos: [{ path: `listing-media/properties/${id}/1.jpg` }] }, publishedAtMs: now - i * DAY, views: 0, saves: 0, ...o });
  };
  for (let i = 0; i < 4; i++) await prop("homes", i, {});
  for (let i = 0; i < 3; i++) await prop("land", i, { category: "LAND", priceMinor: 250_000 * 100, title: `Plot ${i}`, specs: { landSize: 1, landUnit: "acre" } });
  for (let i = 0; i < 2; i++) await prop("rent", i, { purpose: "RENT", priceMinor: 8_000 * 100, rent: { period: "MONTH" } });
}

beforeAll(async () => {
  const { initializeApp, getApps } = await import("firebase-admin/app");
  if (!getApps().length) initializeApp({ projectId: "demo-selo" });
  db = (await import("../src/config")).db;
  M = await import("../src/discover/market");
  await seed();
});

describe("Cars & Property discovery feed", () => {
  it("mixes cars, homes, land and rentals with call-to-action buttons for anyone", async () => {
    const r = await feed(null);
    expect(r.enabled).toBe(true);
    expect(r.items).toHaveLength(8);
    expect(new Set(r.items.map((x: any) => x.type))).toEqual(new Set(["CAR", "PROPERTY"]));
    expect(r.segments.map((s: any) => s.id)).toEqual(["CAR", "HOME", "LAND", "RENT"]);
    const car = r.items.find((x: any) => x.type === "CAR");
    expect(car.cta).toEqual(["OFFER", "BUY_NOW"]);
    expect(car.photos.length).toBeGreaterThan(0);
    const rent = (await feed(null, { segment: "RENT" })).items[0];
    expect(rent.cta).toEqual(["VIEWING", "APPLY"]);
    const home = (await feed(null, { segment: "HOME" })).items[0];
    expect(home.cta).toEqual(["OFFER", "VIEWING"]); // property payments are off in this country: no Buy now
    expect(r.more).toBe(true);
  });

  it("filters to land and pages without repeats", async () => {
    const r = await feed(null, { segment: "LAND" });
    expect(r.items.map((x: any) => x.id).sort()).toEqual([...ids.land].sort());
    const p1 = await feed(null);
    const p2 = await feed(null, { exclude: p1.items.map((x: any) => x.key) });
    expect(p2.items.some((x: any) => p1.items.some((y: any) => y.key === x.key))).toBe(false);
    expect(p1.items.length + p2.items.length).toBe(15);
  });

  it("spreads sellers and segments on a page", async () => {
    const r = await feed(null, { seed: "spread" });
    for (let i = 2; i < r.items.length; i++) expect(new Set([r.items[i - 2], r.items[i - 1], r.items[i]].map((x: any) => x.segment)).size).toBeGreaterThan(1);
  });

  it("learns from what the buyer does: land enquiries bring land to the top", async () => {
    const uid = `buyer_${T}`;
    await db.doc(`users/${uid}`).set({ role: "BUYER", countryCode: CC, fullName: "Test Buyer" });
    const before = await feed(uid, { seed: "a" });
    expect(before.personalised).toBe(false);
    // Enquire about two plots; the third (not seen yet) should lead the feed. The two seen plots are held back for now.
    const events = ids.land.slice(0, 2).flatMap((id) => [{ key: `PROPERTY:${id}`, type: "VIEW", dwellMs: 12_000 }, { key: `PROPERTY:${id}`, type: "VIEWING" }, { key: `PROPERTY:${id}`, type: "SAVE" }]);
    expect((await call(M.market_event, user(uid, { events }))).applied).toBe(6);
    const after = await feed(uid, { seed: "a" });
    expect(after.personalised).toBe(true);
    expect(after.items[0].id).toBe(ids.land[2]);
    expect(after.items[0].reason).toMatch(/land in Lusaka|Similar/);
    expect(after.items.findIndex((x: any) => x.id === ids.land[0])).not.toBe(0);
    expect((await db.doc(`properties/${ids.land[0]}`).get()).get("views")).toBe(1);
    const prof = await call(M.market_profile, user(uid));
    expect(prof.segments[0]).toBe("Land");
    expect(prof.places).toContain("Lusaka");
  });

  it("hides what the buyer isn't interested in, and never shows their own listings", async () => {
    const uid = `hider_${T}`;
    const key = `CAR:${ids.cars[0]}`;
    await call(M.market_event, user(uid, { events: [{ key, type: "HIDE" }] }));
    const all = [...(await feed(uid, { segment: "CAR" })).items];
    expect(all.some((x: any) => x.key === key)).toBe(false);
    const own = await feed(`dealer1_${T}`, { segment: "CAR" });
    expect(own.items.some((x: any) => x.seller.uid === `dealer1_${T}`)).toBe(false);
  });

  it("rejects bad events and needs a signed-in buyer to record them", async () => {
    expect((await errOf(call(M.market_event, user(null, { events: [] }))))?.code).toBe("unauthenticated");
    const r = await call(M.market_event, user(`x_${T}`, { events: [{ key: "PRODUCT:1", type: "VIEW" }, { key: `CAR:${ids.cars[1]}`, type: "HACK" }] }));
    expect(r.applied).toBe(0);
  });

  it("is off where neither cars nor property are open", async () => {
    await ensure();
    const r = await call(M.market_feed, user(null, { countryCode: "ZQ" }));
    expect(r.enabled).toBe(false);
    expect(r.items).toEqual([]);
  });

  it("lets the buyer reset what the feed learnt", async () => {
    const uid = `buyer_${T}`;
    await call(M.market_profile, user(uid, { reset: true }));
    expect((await db.doc(`buyerProfiles/${uid}`).get()).get("market")).toBeUndefined();
  });

  it("feed weights: only a Super Admin changes them, values are clamped and audited", async () => {
    expect((await call(M.admin_market_config, admin("analyst"))).weights.affinity).toBeGreaterThan(0);
    expect((await errOf(call(M.admin_market_config, admin("analyst", { weights: { explore: 0.2 } }))))?.code).toBe("permission-denied");
    const r = await call(M.admin_market_config, admin("super_admin", { weights: { explore: 0.9, featured: 0.01 } }));
    expect(r.weights.explore).toBe(0.3);
    const a = await db.collection("auditLogs").where("action", "==", "market_feed_weights_changed").limit(1).get();
    expect(a.empty).toBe(false);
    await call(M.admin_market_config, admin("super_admin", { weights: {} })); // back to defaults
  });
});
