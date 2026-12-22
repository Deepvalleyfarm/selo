import { describe, expect, it } from "vitest";
import { androidIntentUrl, assetLinks, buyLink, cleanShareId, installReferrer, playStoreUrl, shareText } from "../src/buyNow";

describe("WhatsApp Buy now links", () => {
  it("share link carries the buy intent and share id", () =>
    expect(buyLink("https://mabala-f2d65.web.app", "L1", "abcDEF123")).toBe("https://mabala-f2d65.web.app/l/L1?buy=1&s=abcDEF123"));
  it("WhatsApp text: title, price, Selo Escrow, Buy now link", () =>
    expect(shareText("Tomatoes 5 kg", 8000, "https://x/l/L1?buy=1&s=a")).toBe("Tomatoes 5 kg — K80.00 on SeloNaChipa\n🛡️ Pay safely with Selo Escrow: your money is held until a rider collects your order. No app needed.\n🛒 Buy now: https://x/l/L1?buy=1&s=a"));
  it("install referrer lets the app reopen this listing's checkout after install", () => {
    expect(installReferrer("L1", "abcDEF123")).toBe("listing=L1&s=abcDEF123&buy=1");
    expect(playStoreUrl("L1", null)).toBe("https://play.google.com/store/apps/details?id=selo.Nachipa01&referrer=listing%3DL1%26buy%3D1");
  });
  it("Android intent link opens the app, or falls back to the Play Store with the referrer", () => {
    const u = androidIntentUrl("L1", "abcDEF123");
    expect(u).toMatch(/^intent:\/\/listing\/L1\?buy=1&s=abcDEF123#Intent;scheme=selonachipa;package=selo\.Nachipa01;S\.browser_fallback_url=/);
    expect(decodeURIComponent(u.split("S.browser_fallback_url=")[1].replace(/;end$/, ""))).toBe(playStoreUrl("L1", "abcDEF123"));
  });
  it("assetlinks.json names the package and fingerprints", () =>
    expect(assetLinks(["AA:BB"])).toEqual([{ relation: ["delegate_permission/common.handle_all_urls"], target: { namespace: "android_app", package_name: "selo.Nachipa01", sha256_cert_fingerprints: ["AA:BB"] } }]));
  it("share ids are validated", () => {
    expect(cleanShareId("abcDEF123_-")).toBe("abcDEF123_-");
    expect(cleanShareId("x")).toBeNull(); expect(cleanShareId("../etc")).toBeNull(); expect(cleanShareId(undefined)).toBeNull();
  });
});
