/**
 * Listings posted by an agent are identified as such (who posted it, and the agent's own blue tick), agents' ticks
 * follow their listings, verified listings get the ranking lift, and conversion is measured (taps, carts, paid orders).
 * Real callables on the Firestore + Storage emulators.
 */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.FIREBASE_STORAGE_EMULATOR_HOST = process.env.FIREBASE_STORAGE_EMULATOR_HOST || "127.0.0.1:9199";
process.env.FIREBASE_CONFIG = process.env.FIREBASE_CONFIG || JSON.stringify({ projectId: "demo-selo", storageBucket: "demo-selo.appspot.com" });
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("firebase-admin/messaging", () => ({ getMessaging: () => ({ send: async () => "x", sendEachForMulticast: async () => ({ responses: [] }) }) }));

let db: FirebaseFirestore.Firestore;
let L: typeof import("../src/listings");
let S: typeof import("../src/sellerBadge");
let D: typeof import("../src/discovery");
const T = Date.now().toString(36);
const agent = `agA_${T}`, seller = `agS_${T}`, direct = `agD_${T}`;
const call = <R = any>(fn: any, uid: string, token: Record<string, unknown>, data: unknown): Promise<R> => fn.run({ data, auth: { uid, token }, rawRequest: { ip: "1.1.1.1" } });
const COMP = { admin: "compliance", email: "comp@test" };

async function upload(uid: string) {
  const { getStorage } = await import("firebase-admin/storage");
  const p = `listing-uploads/${uid}/ag${T}/${Math.random().toString(36).slice(2)}.jpg`;
  await getStorage().bucket().file(p).save(Buffer.from(`jpeg-${uid}`), { contentType: "image/jpeg" });
  return p;
}

beforeAll(async () => {
  db = (await import("../src/config")).db;
  L = await import("../src/listings"); S = await import("../src/sellerBadge"); D = await import("../src/discovery");
  await db.doc(`users/${agent}`).set({ role: "AGENT", fullName: "Chanda Agent", countryCode: "ZM", accountStatus: "ACTIVE", kycStatus: "PENDING" });
  await db.doc(`users/${seller}`).set({ role: "SELLER", fullName: "Mutale Shop", storeName: "Mutale Shop", countryCode: "ZM", accountStatus: "ACTIVE", kycStatus: "PENDING" });
  await db.doc(`users/${direct}`).set({ role: "SELLER", fullName: "Direct Seller", countryCode: "ZM", accountStatus: "ACTIVE", kycStatus: "PENDING" });
  await db.doc(`agentLinks/${agent}_${seller}`).set({ agentUid: agent, sellerUid: seller, status: "ACTIVE" });
});

describe("agent-posted listings", () => {
  let agentListing = "", ownListing = "";
  it("an agent can only post for a seller they manage; the listing says it was posted by that agent", async () => {
    await expect(call(L.listing_publish, agent, { role: "AGENT" }, { sellerUid: direct, title: "x", priceNgwee: 100, photoPaths: [await upload(agent)] }))
      .rejects.toThrow(/don't manage/);
    const r = await call(L.listing_publish, agent, { role: "AGENT" }, { sellerUid: seller, title: "Chitenge fabric", priceNgwee: 15000, category: "Fashion",
      photoPaths: [await upload(agent)] });
    agentListing = r.listingId ?? r.id;
    const x = (await db.doc(`listings/${agentListing}`).get()).data()!;
    expect(x).toMatchObject({ sellerUid: seller, agentUid: agent, postedBy: "AGENT", agentName: "Chanda Agent", agentVerified: false });
    const pub = D.publicListing(await db.doc(`listings/${agentListing}`).get());
    expect(pub).toMatchObject({ postedBy: "AGENT", agent: { uid: agent, name: "Chanda Agent", verified: false } });

    const own = await call(L.listing_publish, seller, { role: "SELLER" }, { title: "Own item", priceNgwee: 5000, photoPaths: [await upload(seller)] });
    ownListing = own.listingId ?? own.id;
    expect((await db.doc(`listings/${ownListing}`).get()).get("postedBy")).toBe("SELLER");
    expect(D.publicListing(await db.doc(`listings/${ownListing}`).get())).toMatchObject({ postedBy: "SELLER", agent: null });
  });

  it("older agent listings without the new fields still say posted by an agent; the backfill stamps them", async () => {
    const old = `agOld_${T}`;
    await db.doc(`listings/${old}`).set({ sellerUid: seller, agentUid: agent, status: "live", countryCode: "ZM", title: "Old", sellerVerified: false });
    expect(D.publicListing(await db.doc(`listings/${old}`).get())).toMatchObject({ postedBy: "AGENT", agent: { uid: agent, name: "", verified: false } });
    await expect(call(S.admin_badge_stamp_agents, "u1", { role: "SELLER" }, {})).rejects.toThrow();
    const r = await call(S.admin_badge_stamp_agents, "c1", COMP, {});
    expect(r.stamped).toBeGreaterThanOrEqual(1);
    expect((await db.doc(`listings/${old}`).get()).data()).toMatchObject({ postedBy: "AGENT", agentName: "Chanda Agent", agentVerified: false });
    expect((await call(S.admin_badge_stamp_agents, "c1", COMP, {})).stamped).toBe(0); // idempotent
  });

  it("an agent can apply for the blue tick; when it's granted it shows on every listing they posted, not the seller's own", async () => {
    const g = await call(S.badge_get, agent, { role: "AGENT" }, {});
    expect(g.benefits.join(" ")).toMatch(/listing you post/);
    await db.doc(`users/${agent}`).update({ blueTick: { untilMs: Date.now() + 86_400_000 } });
    await S.syncListings(agent, true);
    expect((await db.doc(`listings/${agentListing}`).get()).data()).toMatchObject({ agentVerified: true, sellerVerified: false });
    expect((await db.doc(`listings/${ownListing}`).get()).get("agentVerified")).toBeUndefined();
    expect(D.toCandidate(await db.doc(`listings/${agentListing}`).get()).verified).toBe(true);
    expect(D.toCandidate(await db.doc(`listings/${ownListing}`).get()).verified).toBe(false);
    await S.syncListings(agent, false);
    expect((await db.doc(`listings/${agentListing}`).get()).get("agentVerified")).toBe(false);
  });

  it("paid orders and refunds are counted on every listing (conversion), stock only when tracked", async () => {
    const before = (await db.doc(`listings/${ownListing}`).get()).data()!;
    await L.adjustStock([{ listingId: ownListing, qty: 2 }], -1);
    let x = (await db.doc(`listings/${ownListing}`).get()).data()!;
    expect(x.stats.orders).toBe(1); expect(x.stock).toBe(before.stock);
    await L.adjustStock([{ listingId: ownListing, qty: 2 }], 1);
    x = (await db.doc(`listings/${ownListing}`).get()).data()!;
    expect(x.stats.orders).toBe(0);
  });

  it("the conversion report compares verified with unverified listings (admins only)", async () => {
    await db.doc(`listings/${agentListing}`).update({ status: "live", publishedAt: new Date(), countryCode: "ZM", agentVerified: true,
      "stats.views": 100, "stats.taps": 20, "stats.carts": 6, "stats.orders": 3 });
    await expect(call(S.admin_badge_conversion, "u1", { role: "SELLER" }, {})).rejects.toThrow();
    const r = await call(S.admin_badge_conversion, "c1", COMP, { countryCode: "ZM" });
    expect(r.verified.listings).toBeGreaterThanOrEqual(1);
    expect(r.verified.orders).toBeGreaterThanOrEqual(3);
    expect(r.agentVerified.listings).toBeGreaterThanOrEqual(1);
    expect(r.note).toMatch(/Observed/);
  });
});
