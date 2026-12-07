import { describe, expect, it } from "vitest";
import { areaChain, cityAccess, inScope, validateScope, visibleCities, type Hierarchy } from "../src/franchise/scope";

const h: Hierarchy = {
  provinces: [{ id: "lusaka-province", countryCode: "ZM" }, { id: "copperbelt", countryCode: "ZM" }],
  cities: [{ id: "lusaka", provinceId: "lusaka-province" }, { id: "kafue", provinceId: "lusaka-province" }, { id: "ndola", provinceId: "copperbelt" }],
  zones: [{ id: "z-woodlands", cityId: "lusaka" }, { id: "z-matero", cityId: "lusaka" }, { id: "z-ndola-cbd", cityId: "ndola" }],
};

describe("area chain", () => {
  it("walks zone → city → province → country", () => {
    expect(areaChain(h, { zoneId: "z-woodlands" })).toEqual(["zone:z-woodlands", "city:lusaka", "province:lusaka-province", "country:ZM"]);
    expect(areaChain(h, { cityId: "ndola" })).toEqual(["city:ndola", "province:copperbelt", "country:ZM"]);
  });
  it("a record with no area has an empty chain", () => expect(areaChain(h, {})).toEqual([]));
  it("empty strings are treated as unknown", () => expect(areaChain(h, { zoneId: "z-matero", cityId: "" })).toContain("city:lusaka"));
});

describe("scope checks", () => {
  it("global (null) sees everything, including records with no area", () => {
    expect(inScope(null, [])).toBe(true);
    expect(inScope(null, areaChain(h, { cityId: "ndola" }))).toBe(true);
  });
  it("a province scope covers its cities and zones only", () => {
    const s = ["province:lusaka-province"];
    expect(inScope(s, areaChain(h, { zoneId: "z-matero" }))).toBe(true);
    expect(inScope(s, areaChain(h, { cityId: "kafue" }))).toBe(true);
    expect(inScope(s, areaChain(h, { zoneId: "z-ndola-cbd" }))).toBe(false);
  });
  it("a scoped admin never sees records without an area", () => expect(inScope(["country:ZM"], [])).toBe(false));
  it("an empty scope sees nothing", () => expect(inScope([], areaChain(h, { cityId: "lusaka" }))).toBe(false));
  it("zone scope gives partial city access", () => {
    const s = ["zone:z-woodlands"];
    expect(cityAccess(s, h, "lusaka")).toBe("partial");
    expect(cityAccess(s, h, "ndola")).toBe("none");
    expect(cityAccess(["city:lusaka"], h, "lusaka")).toBe("full");
    expect(inScope(s, areaChain(h, { zoneId: "z-matero" }))).toBe(false);
    expect([...visibleCities(s, h)!]).toEqual(["lusaka"]);
  });
});

describe("granting a scope", () => {
  it("accepts known areas and de-duplicates", () => {
    expect(validateScope(["city:lusaka", "city:lusaka", "zone:z-matero", "country:ZM"], h)).toEqual({ scope: ["city:lusaka", "zone:z-matero", "country:ZM"], problems: [] });
  });
  it("rejects unknown areas, wrong kinds and empty lists", () => {
    expect(validateScope(["city:atlantis"], h).problems).toEqual(["Unknown area city:atlantis."]);
    expect(validateScope(["planet:earth"], h).problems.length).toBe(1);
    expect(validateScope([], h).problems).toEqual(["Choose at least one area."]);
    expect(validateScope("city:lusaka", h).problems.length).toBe(1);
    expect(validateScope(["country:KE"], h).problems.length).toBe(1);
  });
});
