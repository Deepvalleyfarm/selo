import { describe, expect, it } from "vitest";
import { LAUNCH_COUNTRIES } from "../src/phone";
import { catalogueFor, cityIdFor, correctTyped, nearCity, provinceIdFor, spreadPoint } from "../src/geozones/countries";
import { inZambia } from "../src/geozones/core";

describe("main cities catalogue", () => {
  it("lists Zambia's gazetteer cities with their neighbourhoods as zone suggestions", () => {
    const zm = catalogueFor("ZM");
    expect(zm).toHaveLength(20);
    const lusaka = zm.find((c) => c.key === "lusaka")!;
    expect(lusaka).toMatchObject({ name: "Lusaka", region: "Lusaka Province" });
    expect(lusaka.neighbourhoods).toContain("Kanyama");
  });

  it("has main cities for every launch country, inside sensible coordinates", () => {
    for (const lc of LAUNCH_COUNTRIES) {
      const cs = catalogueFor(lc.code);
      expect(cs.length, lc.code).toBeGreaterThanOrEqual(5);
      for (const c of cs) {
        expect(Math.abs(c.centroid.lat)).toBeLessThan(36); expect(c.centroid.lng).toBeGreaterThan(0); expect(c.centroid.lng).toBeLessThan(45);
        expect(c.key.startsWith(`${lc.code.toLowerCase()}-`)).toBe(true);
        expect(c.radiusM).toBeGreaterThanOrEqual(5000);
      }
      expect(new Set(cs.map((c) => c.key)).size).toBe(cs.length);
    }
    expect(catalogueFor("KE")[0]).toMatchObject({ key: "ke-nairobi", name: "Nairobi" });
    expect(catalogueFor("XX")).toEqual([]);
  });

  it("builds ids that keep Zambia's existing ids and never collide across countries", () => {
    expect(cityIdFor("ZM", "Kitwe")).toBe("kitwe");
    expect(cityIdFor("ZM", "Kapiri Mposhi")).toBe("kapiri_mposhi");
    expect(cityIdFor("BW", "Gaborone")).toBe("bw-gaborone");
    expect(provinceIdFor("ZM", "North-Western")).toBe("north-western-province");
    expect(provinceIdFor("ZA", "Western Cape")).toBe("za-western-cape");
  });

  it("accepts zone centres in or near the city only", () => {
    const nairobi = { centroid: { lat: -1.2921, lng: 36.8219 }, radiusM: 20_000 };
    expect(nearCity({ lat: -1.26, lng: 36.80 }, nairobi)).toBe(true);
    expect(nearCity({ lat: -4.04, lng: 39.67 }, nairobi)).toBe(false); // Mombasa
  });

  it("fixes typed slips and picks a stable point inside the city", () => {
    expect(correctTyped({ lat: -15.4, lng: 28.3 }, inZambia)).toEqual({ lat: -15.4, lng: 28.3 });
    expect(correctTyped({ lat: 15.4, lng: 28.3 }, inZambia)).toEqual({ lat: -15.4, lng: 28.3 });
    expect(correctTyped({ lat: 28.3, lng: -15.4 }, inZambia)).toEqual({ lat: -15.4, lng: 28.3 });
    expect(correctTyped({ lat: -1.29, lng: 36.82 }, inZambia)).toBeNull();
    const kitwe = { centroid: { lat: -12.80, lng: 28.21 }, radiusM: 12_000 };
    for (const n of ["Parklands", "Nkana East", "Chimwemwe", "Riverside"]) {
      const p = spreadPoint(kitwe, n);
      expect(p).toEqual(spreadPoint(kitwe, n.toUpperCase()));
      expect(nearCity(p, { ...kitwe, radiusM: 0 + kitwe.radiusM })).toBe(true); expect(inZambia(p)).toBe(true);
    }
    expect(spreadPoint(kitwe, "Parklands")).not.toEqual(spreadPoint(kitwe, "Riverside"));
  });
});
