import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { QUICK_PROMPTS, REPEAT_MS, canPrepare, listingPhotos, photosKey, pickPrepared, preparedDrafts, versionFor } from "../src/fashion/prepare-rules";

const copy = (t: string) => ({ title: t, description: `${t} with puff sleeves.`, whatsapp: t, facebook: t, tiktok: t });
const raw = { ...copy("Red Dress"), audience: "women", productType: "Dresses", department: "clothing", brandSeen: "Zara",
  versions: { p0: { ...copy("Premium Red Dress"), title: "Premium Genuine Red Dress" }, p1: copy("Catalogue Red Dress"), p2: copy("Red Dress 15% Off"), p3: { title: "incomplete" } } };
const photos = ["https://a/1.jpg", "https://a/2.jpg"];
const doc = { status: "ready", key: photosKey(photos), drafts: JSON.stringify(preparedDrafts(raw)), served: {} };
const ask = (o: object = {}, d: any = doc, now?: number) => pickPrepared(d, { photos, ...o }, now);

describe("Fashion drafts prepared ahead of time", () => {
  it("the quick prompts are exactly the app's", () => {
    const kt = readFileSync(new URL("../../android/app/src/main/java/selo/Nachipa01/domain/Fashion.kt", import.meta.url), "utf8");
    const line = /val PROMPTS = listOf\((.*)\)/.exec(kt)![1];
    expect([...line.matchAll(/"([^"]+)"/g)].map((m) => m[1])).toEqual(QUICK_PROMPTS);
  });
  it("answers each quick prompt with its own version, cleaned like a live draft", () => {
    expect(ask()?.draft.title).toBe("Red Dress");
    const p = ask({ instruction: "Create a premium advertisement" })!;
    expect(p.version).toBe("p0"); expect(p.draft.title).toBe("Premium Red Dress"); expect(p.draft.suggestions.brand).toBe("Zara");
    expect(ask({ instruction: QUICK_PROMPTS[2] })?.draft.title).toBe("Red Dress 15% Off");
  });
  it("goes live for the seller's own words, an incomplete version, or other photos", () => {
    expect(versionFor("20% off this week")).toBeNull();
    expect(ask({ instruction: "20% off this week" })).toBeNull();
    expect(ask({ instruction: QUICK_PROMPTS[3] })).toBeNull();
    expect(ask({ photos: [photos[0]] })).toBeNull();
    expect(ask({ photos: [...photos].reverse() })).not.toBeNull();
  });
  it("goes live when the seller picks another audience or type", () => {
    expect(ask({ audience: "women", productType: "Dresses" })).not.toBeNull();
    expect(ask({ audience: "men" })).toBeNull(); expect(ask({ productType: "Skirts" })).toBeNull();
  });
  it("'Create again' writes a new one; a later visit is instant again", () => {
    const now = Date.now(), d = { ...doc, served: { base: now - 60_000 } };
    expect(ask({}, d, now)).toBeNull(); expect(ask({ instruction: QUICK_PROMPTS[0] }, d, now)).not.toBeNull();
    expect(ask({}, d, now + REPEAT_MS)).not.toBeNull();
  });
  it("never uses an unfinished or damaged draft", () => {
    expect(ask({}, null)).toBeNull(); expect(ask({}, { ...doc, status: "preparing" })).toBeNull(); expect(ask({}, { ...doc, drafts: "{" })).toBeNull();
    expect(preparedDrafts({})).toEqual({}); expect(preparedDrafts(null)).toEqual({});
  });
  it("prepares only the seller's own fashion listings with photos", () => {
    const l = { category: "Fashion", sellerUid: "u", status: "live", thumbUrl: photos[0], photoUrls: photos };
    expect(listingPhotos(l)).toEqual(photos); expect(canPrepare(l)).toBe(true);
    for (const x of [{ category: "Food" }, { origin: "partner" }, { status: "deleted" }, { thumbUrl: null, photoUrls: [] }]) expect(canPrepare({ ...l, ...x })).toBe(false);
  });
});
