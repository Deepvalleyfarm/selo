import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { deleteApp, getApps, initializeApp } from "firebase-admin/app";
import { publicUrl, withCover } from "../src/media/publicUrl";

/** Files go to the default bucket, so addresses must name it: newer projects use <project>.firebasestorage.app. */
const NEW = "demo-photos.firebasestorage.app";
const at = (bucket: string, p: string) => `https://firebasestorage.googleapis.com/v0/b/${bucket}/o/${encodeURIComponent(p)}?alt=media`;
const FILE = "listing-media/properties/p1/photo-1-0.jpg";
const keep = process.env.GCLOUD_PROJECT;

beforeAll(async () => {
  process.env.GCLOUD_PROJECT = "demo-photos";
  await Promise.all(getApps().map((a) => deleteApp(a)));
  initializeApp({ projectId: "demo-photos", storageBucket: NEW });
});
afterAll(async () => { await Promise.all(getApps().map((a) => deleteApp(a))); if (keep === undefined) delete process.env.GCLOUD_PROJECT; else process.env.GCLOUD_PROJECT = keep; });

describe("public media addresses", () => {
  it("name the bucket files are written to", () => {
    expect(publicUrl(FILE)).toBe(at(NEW, FILE));
    expect(publicUrl(`/${FILE}`)).toBe(at(NEW, FILE));
    expect(publicUrl(null)).toBeNull();
    expect(publicUrl("")).toBeNull();
  });
  it("correct an address saved earlier with the guessed bucket", () => {
    const saved = at("demo-photos.appspot.com", FILE);
    expect(publicUrl(saved)).toBe(at(NEW, FILE));
    expect(publicUrl(publicUrl(saved))).toBe(at(NEW, FILE));
    expect(withCover({ a: 1, coverUrl: saved })).toEqual({ a: 1, coverUrl: at(NEW, FILE) });
    expect(withCover({ a: 1 })).toEqual({ a: 1 });
  });
  it("leave every other address alone", () => {
    for (const u of ["https://res.cloudinary.com/x/a.jpg", at("other.appspot.com", FILE), `${at("demo-photos.appspot.com", "profiles/u/a.jpg")}`, `${at("demo-photos.appspot.com", FILE)}&token=abc`])
      expect(publicUrl(u)).toBe(u);
  });
  it("are the same for property, car and car hire", async () => {
    const [re, auto, hire] = await Promise.all([import("../src/realestate/store"), import("../src/auto/store"), import("../src/hire/store")]);
    for (const s of [re, auto, hire]) expect(s.publicUrl(FILE)).toBe(at(NEW, FILE));
  });
});

describe("property photos saved under the older key", () => {
  it("are read like the current ones", async () => {
    const { card, cover, photosOf } = await import("../src/realestate/store");
    const l = { category: "RESIDENTIAL", purpose: "SALE", currency: "ZMW", priceMinor: 100, media: { photos: [] }, "media.photos": [{ path: FILE }] };
    expect(cover(l)).toBe(at(NEW, FILE));
    expect(card("p1", l)).toMatchObject({ coverUrl: at(NEW, FILE), photos: [at(NEW, FILE)], photoCount: 1 });
    expect(photosOf({ media: { photos: [{ path: "a" }] }, "media.photos": [{ path: "b" }] })).toEqual([{ path: "a" }]);
    expect(card("p2", { ...l, "media.photos": undefined })).toMatchObject({ coverUrl: null, photos: [], photoCount: 0 });
  });
});
