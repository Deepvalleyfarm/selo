/** Prepared Fashion drafts on the emulator: written once per set of photos, then answered without calling the AI. */
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-selo";
process.env.GEMINI_API_KEY = "test";
import { beforeAll, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ generate: vi.fn() }));
vi.mock("../src/gemini", () => ({ generate: h.generate }));
const copy = (t: string) => ({ title: t, description: `${t} with puff sleeves.`, whatsapp: t, facebook: t, tiktok: t });
const answer = { ...copy("Red Dress"), audience: "women", productType: "Dresses", department: "clothing",
  versions: { p0: copy("Premium Red Dress"), p1: copy("B"), p2: copy("C"), p3: copy("D") } };
const T = Date.now().toString(36), uid = `fp-${T}`, id = `fpl-${T}`;
const photo = (n: number) => `https://firebasestorage.googleapis.com/v0/b/demo/o/${n}.jpg?alt=media`;
let db: FirebaseFirestore.Firestore, A: typeof import("../src/fashion/ai"), P: typeof import("../src/fashion/prepare"), F: typeof import("../src/fashion");
const run = (fn: any, data: object, who = uid) => fn.run({ data, auth: { uid: who, token: { role: "SELLER" } }, rawRequest: {} });
const ask = (o: object = {}, who = uid) => run(A.fashion_analyze, { listingId: id, photos: [photo(1)], instruction: "Create a premium advertisement", ...o }, who);

beforeAll(async () => {
  db = (await import("../src/config")).db;
  A = await import("../src/fashion/ai"); P = await import("../src/fashion/prepare"); F = await import("../src/fashion");
  h.generate.mockImplementation(async () => ({ text: JSON.stringify(answer) }));
  globalThis.fetch = vi.fn(async () => new Response(new Uint8Array([255, 216, 255]), { status: 200 })) as any;
  await db.doc("platformConfig/fashion").set({ enabled: true, aiDailyLimit: 5 });
  await db.doc(`users/${uid}`).set({ role: "SELLER", storeName: "Style Hub" });
  await db.doc(`listings/${id}`).set({ sellerUid: uid, title: "dress", category: "Fashion", status: "live", publishedAt: new Date(), thumbUrl: photo(1), photoUrls: [photo(1)] });
});

it("writes one draft per set of photos, even when triggered twice at once", async () => {
  const r = await Promise.all([P.prepareListing(id), P.prepareListing(id)]);
  expect(r.sort()).toEqual(["ready", "skipped"]); expect(h.generate).toHaveBeenCalledTimes(1);
  expect(h.generate.mock.calls[0][0].config.thinkingConfig.thinkingLevel).toBe("LOW");
});
it("answers the tap without the AI or the daily allowance, and only for the owner", async () => {
  await expect(ask({}, "someone-else")).rejects.toThrow(/not found/i);
  h.generate.mockClear();
  const t = Date.now(), r = await ask();
  console.info(`prepared answer: ${Date.now() - t} ms (emulator)`);
  expect(r.draft.title).toBe("Premium Red Dress"); expect(h.generate).not.toHaveBeenCalled();
  expect((await db.collection("adgenUsage").where("uid", "==", `fashion_${uid}`).get()).size).toBe(0);
});
it("'Create again' and the seller's own words run live", async () => {
  h.generate.mockClear();
  await ask(); await ask({ instruction: "20% off this week" });
  expect(h.generate).toHaveBeenCalledTimes(2);
});
it("a model that refuses the speed settings is asked again without them", async () => {
  h.generate.mockClear(); h.generate.mockRejectedValueOnce(new Error("400 INVALID_ARGUMENT: Thinking level LOW is not supported"));
  await ask({ instruction: "own words" });
  expect(h.generate).toHaveBeenCalledTimes(2); expect(h.generate.mock.calls[1][0].config.thinkingConfig).toBeUndefined();
});
it("new photos get a new draft; opening the studio requests drafts for older listings; the switch is respected", async () => {
  await db.doc(`listings/${id}`).update({ photoUrls: [photo(1), photo(2)] });
  expect(await P.prepareSeller(uid)).toBe(1); expect(await P.prepareSeller(uid)).toBe(0);
  await run(F.fashion_sizeSystems, {}); expect((await db.doc(`fashionPrepare/${uid}`).get()).exists).toBe(true);
  await db.doc("platformConfig/fashion").set({ enabled: false });
  expect(await P.prepareListing(id)).toBe("skipped"); await expect(ask()).rejects.toThrow(/isn't switched on/);
  await db.doc("platformConfig/fashion").set({ enabled: true });
});
