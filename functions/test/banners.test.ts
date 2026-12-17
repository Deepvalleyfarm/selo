import { describe, expect, it } from "vitest";
import { argb, checkBanner, checkExternalUrl, isUploadedBannerImage, legacyNgwee, LAYOUTS, TEMPLATES, targetIsLive, TYPES } from "../src/banners/rules";

const NOW = 1_800_000_000_000;
const IMG = "https://firebasestorage.googleapis.com/v0/b/mabala-f2d65.appspot.com/o/content%2Fbanners%2F1700-a.jpg?alt=media&token=x";
const base = { slot: 2, templateId: "electronics-neon", title: "Smartphone 128 GB, 1-yr warranty", seller: "Bashi Tembo Electronics · Lusaka CBD",
  priceText: "K2,450", badge: "-10%", cta: "Buy now", link: { kind: "listing", id: "L123" }, placements: ["welcome", "home"] };

describe("banner template catalogue", () => {
  it("has templates for every business type the admin asked for", () => {
    for (const t of ["food", "clothing", "cars", "realestate", "electronics"]) expect(TEMPLATES.filter((x) => x.type === t).length).toBeGreaterThanOrEqual(3);
  });
  it("every template is well formed and unique", () => {
    const ids = new Set<string>();
    for (const t of TEMPLATES) {
      expect(ids.has(t.id)).toBe(false); ids.add(t.id);
      expect(TYPES.some((x) => x.id === t.type)).toBe(true);
      expect(LAYOUTS).toContain(t.layout);
      for (const c of [t.colorA, t.colorB, t.ink, t.accent, t.accentInk]) expect(c).toMatch(/^#[0-9A-F]{6}$/);
    }
    for (const ty of TYPES) expect(ty.sample.title.length).toBeLessThanOrEqual(48);
  });
  it("converts colours to the app's ARGB numbers", () => { expect(argb("#7A0016")).toBe(0xff7a0016); });
});

describe("checkBanner", () => {
  it("builds the stored banner from the template", () => {
    const { problems, doc } = checkBanner({ ...base, imageUrl: IMG }, NOW);
    expect(problems).toEqual([]);
    expect(doc).toMatchObject({ type: "advert", slot: 2, active: true, layout: "split", colorA: 0xff1a1a2e, cta: "Buy now", imageUrl: IMG,
      link: { kind: "listing", id: "L123", url: null }, listingId: "L123", category: "electronics", priceNgwee: 245000, placements: ["welcome", "home"] });
  });
  it("lists every problem in plain words", () => {
    const { problems, doc } = checkBanner({ slot: 11, templateId: "nope", title: "x", link: { kind: "listing", id: "" }, placements: [] }, NOW);
    expect(doc).toBeNull();
    expect(problems.join(" ")).toMatch(/slot from 1 to 10/);
    expect(problems.join(" ")).toMatch(/design template/);
    expect(problems.join(" ")).toMatch(/headline/);
    expect(problems.join(" ")).toMatch(/product the button opens/);
    expect(problems.join(" ")).toMatch(/welcome screen, the home screen or both/);
  });
  it("external links must be https public addresses", () => {
    expect(checkExternalUrl("https://shop.example.com/sale")).toBeNull();
    expect(checkExternalUrl("http://example.com")).toMatch(/https/);
    expect(checkExternalUrl("javascript:alert(1)")).toMatch(/https/);
    expect(checkExternalUrl("https://user:pw@example.com")).toMatch(/password/);
    expect(checkExternalUrl("https://10.0.0.1/x")).toMatch(/public/);
    const ok = checkBanner({ ...base, link: { kind: "url", url: "https://shop.example.com/sale" } }, NOW);
    expect(ok.doc?.link).toEqual({ kind: "url", id: null, url: "https://shop.example.com/sale" });
    expect(ok.doc?.listingId).toBeNull();
  });
  it("only accepts photos uploaded in the studio, or the linked item's own photo", () => {
    expect(isUploadedBannerImage(IMG)).toBe(true);
    expect(isUploadedBannerImage("https://evil.example.com/a.jpg")).toBe(false);
    expect(isUploadedBannerImage("https://firebasestorage.googleapis.com/v0/b/x/o/kyc%2Fu1%2Fid.jpg")).toBe(false);
    expect(checkBanner({ ...base, imageUrl: "https://evil.example.com/a.jpg" }, NOW).problems.join()).toMatch(/Upload the photo/);
    expect(checkBanner({ ...base, imageFrom: "target" }, NOW, "https://cdn/listing.jpg").doc?.imageUrl).toBe("https://cdn/listing.jpg");
    expect(checkBanner({ ...base, imageFrom: "target" }, NOW, null).problems.join()).toMatch(/no photo/);
  });
  it("photo templates need a photo", () => {
    expect(checkBanner({ ...base, templateId: "cars-showroom" }, NOW).problems.join()).toMatch(/full photo design/);
    expect(checkBanner({ ...base, templateId: "cars-showroom", imageUrl: IMG }, NOW).problems).toEqual([]);
  });
  it("a button needs text; no link hides the button", () => {
    expect(checkBanner({ ...base, cta: "" }, NOW).problems.join()).toMatch(/button text/);
    expect(checkBanner({ ...base, cta: "Shop now", link: { kind: "none" } }, NOW).doc?.cta).toBe("");
  });
  it("end dates must be in the future", () => {
    expect(checkBanner({ ...base, endsAtMs: NOW - 1 }, NOW).problems.join()).toMatch(/future/);
    expect(checkBanner({ ...base, endsAtMs: NOW + 86_400_000 }, NOW).doc?.endsAtMs).toBe(NOW + 86_400_000);
  });
  it("legacy K amounts for older apps", () => {
    expect(legacyNgwee("K2,450")).toBe(245000);
    expect(legacyNgwee("ZMW 12.50")).toBe(1250);
    expect(legacyNgwee("KES 1,250,000")).toBe(0);
    expect(legacyNgwee("From K99")).toBe(0);
  });
  it("only live items can be linked", () => {
    expect(targetIsLive("listing", { status: "live" })).toBe(true);
    expect(targetIsLive("listing", { status: "paused" })).toBe(false);
    expect(targetIsLive("car", { status: "AVAILABLE" })).toBe(true);
    expect(targetIsLive("car", { status: "SOLD" })).toBe(false);
    expect(targetIsLive("property", { status: "ACTIVE" })).toBe(true);
    expect(targetIsLive("property", { status: "DRAFT" })).toBe(false);
    expect(targetIsLive("shop", { role: "SELLER" })).toBe(true);
    expect(targetIsLive("shop", { role: "BUYER" })).toBe(false);
    expect(targetIsLive("listing", undefined)).toBe(false);
  });
});
