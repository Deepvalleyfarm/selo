/** Banner studio callables on the Firestore emulator: publish, link checks, audit, roles, remove. */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
import { beforeAll, describe, expect, it } from "vitest";

let db: FirebaseFirestore.Firestore;
let B: typeof import("../src/banners");
const T = Date.now().toString(36);
const call = <X = any>(fn: unknown, req: unknown): Promise<X> => (fn as any).run(req);
const errOf = async (p: Promise<unknown>) => { try { await p; return null; } catch (e: any) { return { code: e.code as string, message: String(e.message) }; } };
const admin = (role: string, data: Record<string, unknown> = {}) => ({ data, auth: { uid: `${role}-${T}`, token: { admin: role, email: `${role}@test` } }, rawRequest: { ip: "10.0.0.1", headers: {} } });
const IMG = "https://firebasestorage.googleapis.com/v0/b/demo-selo.appspot.com/o/content%2Fbanners%2Fa.jpg?alt=media";
const SLOT = 9;

beforeAll(async () => {
  db = (await import("../src/config")).db;
  B = await import("../src/banners");
  await db.doc(`listings/bl_live_${T}`).set({ title: `Banner phone ${T}`, sellerName: "Bashi Tembo Electronics", priceNgwee: 245000, status: "live", publishedAt: new Date(), thumbUrl: "https://cdn.test/phone.jpg" });
  await db.doc(`listings/bl_paused_${T}`).set({ title: "Paused", sellerName: "X", priceNgwee: 100, status: "paused", publishedAt: new Date() });
  await db.doc(`vehicles/bv_${T}`).set({ specs: { year: 2018, make: "Toyota", model: "Hilux" }, dealerName: "Dealer", town: "Lusaka", priceMinor: 38_500_000, currency: "ZMW", status: "AVAILABLE" });
});

const banner = (over: Record<string, unknown> = {}) => ({ slot: SLOT, templateId: "electronics-neon", title: "Smartphone 128 GB", seller: "Bashi Tembo Electronics · Lusaka CBD",
  priceText: "K2,450", cta: "Buy now", link: { kind: "listing", id: `bl_live_${T}` }, placements: ["welcome", "home"], imageUrl: IMG, ...over });

describe("banner studio", () => {
  it("a moderator publishes a banner that the app reads from contentBlocks", async () => {
    const r = await call(B.admin_bannerSave, admin("moderator", banner()));
    expect(r.ok).toBe(true);
    const d = (await db.doc(`contentBlocks/advert-${SLOT}`).get()).data()!;
    expect(d).toMatchObject({ type: "advert", slot: SLOT, active: true, layout: "split", title: "Smartphone 128 GB", cta: "Buy now", listingId: `bl_live_${T}`,
      link: { kind: "listing", id: `bl_live_${T}` }, imageUrl: IMG, updatedBy: `moderator-${T}`, priceNgwee: 245000 });
    const logs = await db.collection("auditLogs").where("target", "==", `contentBlocks/advert-${SLOT}`).where("action", "==", "banner.save").get();
    expect(logs.size).toBeGreaterThan(0);
  });
  it("the product's own photo can be reused", async () => {
    const r = await call(B.admin_bannerSave, admin("moderator", banner({ imageUrl: null, imageFrom: "target" })));
    expect(r.ok).toBe(true);
    expect((await db.doc(`contentBlocks/advert-${SLOT}`).get()).get("imageUrl")).toBe("https://cdn.test/phone.jpg");
  });
  it("refuses links to items buyers can't open, and explains problems", async () => {
    const paused = await call(B.admin_bannerSave, admin("moderator", banner({ link: { kind: "listing", id: `bl_paused_${T}` } })));
    expect(paused.ok).toBe(false);
    expect(paused.problems[0]).toMatch(/isn't live/);
    const bad = await call(B.admin_bannerSave, admin("moderator", banner({ link: { kind: "url", url: "http://insecure.example.com" } })));
    expect(bad.ok).toBe(false);
    expect(bad.problems.join()).toMatch(/https/);
  });
  it("finds products and cars to link, with words, price and photo prefilled", async () => {
    const l = await call(B.admin_bannerTargets, admin("moderator", { kind: "listing", q: `banner phone ${T}` }));
    expect(l.items[0]).toMatchObject({ id: `bl_live_${T}`, priceText: "K2,450", imageUrl: "https://cdn.test/phone.jpg" });
    expect(l.items.some((x: any) => x.id === `bl_paused_${T}`)).toBe(false);
    const c = await call(B.admin_bannerTargets, admin("moderator", { kind: "car", q: `bv_${T}` }));
    expect(c.items[0]).toMatchObject({ id: `bv_${T}`, title: "2018 Toyota Hilux", priceText: "K385,000" });
  });
  it("only moderators (and super admins) can publish", async () => {
    expect((await errOf(call(B.admin_bannerSave, admin("finance", banner()))))?.code).toBe("permission-denied");
    expect((await call(B.admin_bannerSave, admin("super_admin", banner()))).ok).toBe(true);
  });
  it("removes a slot", async () => {
    await call(B.admin_bannerRemove, admin("moderator", { slot: SLOT }));
    expect((await db.doc(`contentBlocks/advert-${SLOT}`).get()).exists).toBe(false);
  });
});
