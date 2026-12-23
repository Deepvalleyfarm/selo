import { describe, expect, it } from "vitest";
import { categoryOf, cellOf, overpassQuery, parseOverpass, validPoint } from "../src/places-rules";

describe("places rules", () => {
  it("cells are stable and cover a 3×3 block", () => {
    const a = cellOf(-15.4167, 28.2833), b = cellOf(-15.4199, 28.2801);
    expect(a.key).toBe(b.key);
    expect(a.north - a.south).toBeCloseTo(0.15, 6);
    expect(a.south).toBeLessThan(-15.4167); expect(a.north).toBeGreaterThan(-15.4167);
  });
  it("query asks for every category inside the box", () => {
    const q = overpassQuery(cellOf(-15.4, 28.3));
    for (const v of ["restaurant", "hotel", "guest_house", "fuel", "pharmacy", "atm", "supermarket"]) expect(q).toContain(v);
    expect(q).toMatch(/^\[out:json\]/);
  });
  it("categorises by OSM tags", () => {
    expect(categoryOf({ amenity: "fuel" })).toBe("fuel");
    expect(categoryOf({ tourism: "guest_house" })).toBe("lodging");
    expect(categoryOf({ amenity: "fast_food" })).toBe("food");
    expect(categoryOf({ amenity: "bench" })).toBeNull();
  });
  it("parses nodes and ways, keeps named places only, names ATMs by operator, dedupes", () => {
    const out = parseOverpass({ elements: [
      { type: "node", id: 1, lat: -15.41, lon: 28.28, tags: { amenity: "fuel", name: "Puma Cairo Road" } },
      { type: "way", id: 2, center: { lat: -15.42, lon: 28.29 }, tags: { tourism: "hotel", name: "Lodge A" } },
      { type: "node", id: 3, lat: -15.43, lon: 28.3, tags: { amenity: "restaurant" } },
      { type: "node", id: 4, lat: -15.44, lon: 28.31, tags: { amenity: "atm", operator: "Zanaco" } },
      { type: "node", id: 1, lat: -15.41, lon: 28.28, tags: { amenity: "fuel", name: "Puma Cairo Road" } },
      { type: "node", id: 5, lat: 99, lon: 28.31, tags: { amenity: "fuel", name: "Bad" } },
    ] });
    expect(out.map((p) => [p.id, p.cat, p.name])).toEqual([["n1", "fuel", "Puma Cairo Road"], ["w2", "lodging", "Lodge A"], ["n4", "money", "Zanaco ATM"]]);
    expect(parseOverpass(null)).toEqual([]);
  });
  it("validates points", () => {
    expect(validPoint(-15.4, 28.3)).toBe(true);
    expect(validPoint("1", 2)).toBe(false); expect(validPoint(91, 0)).toBe(false); expect(validPoint(NaN, 0)).toBe(false);
  });
});
