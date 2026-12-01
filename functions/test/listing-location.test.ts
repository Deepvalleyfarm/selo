/** Listing location label and tolerant parsing of the auto-fill model's JSON. */
import { describe, expect, it } from "vitest";
import { listingLocation, parseModelJson } from "../src/listings";

describe("listing location", () => {
  it("area, stand number and town make the buyer-facing label", () => {
    expect(listingLocation({ area: "Kabwata Market", standNo: "14", district: "Lusaka" }).label).toBe("Kabwata Market, Stand 14, Lusaka");
    expect(listingLocation({ area: "Comesa Market", standNo: "Shop B7", district: "Lusaka" }).label).toBe("Comesa Market, Shop B7, Lusaka");
    expect(listingLocation({ district: "Kitwe" }, { storeLocation: { area: "Chisokone Market", standNo: "3" } }).label).toBe("Chisokone Market, Stand 3, Kitwe");
  });
  it("keeps a real position only", () => {
    expect(listingLocation({ lat: -15.43, lng: 28.3 }).geo).toEqual({ lat: -15.43, lng: 28.3 });
    expect(listingLocation({ lat: 0, lng: 0 }).geo).toBeNull();
    expect(listingLocation({ lat: "x" }).geo).toBeNull();
  });
});

describe("auto-fill model output", () => {
  it("accepts plain JSON, fenced JSON and JSON with text around it", () => {
    expect(parseModelJson('{"title":"Tomatoes"}')).toEqual({ title: "Tomatoes" });
    expect(parseModelJson('```json\n{"title":"Tomatoes"}\n```')).toEqual({ title: "Tomatoes" });
    expect(parseModelJson('Here you go: {"title":"Tomatoes"} hope it helps')).toEqual({ title: "Tomatoes" });
    expect(() => parseModelJson("no json")).toThrow();
  });
});
