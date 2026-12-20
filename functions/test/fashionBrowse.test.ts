import { describe, expect, it } from "vitest";
import { cleanFilters, effectivePrice, facets, matchFashion } from "../src/fashion/browse";

const dress = { title: "Floral dress", priceNgwee: 25_000, discountPct: 10, stock: 7, province: "Lusaka", district: "Lusaka", tags: ["summer"],
  fashion: { audience: "women", department: "clothing", productType: "Dresses", brand: "Zara", material: "Cotton", style: ["casual"], occasion: ["holidays"] },
  variants: [{ size: "M", colour: "Red", stock: 5, priceNgwee: null }, { size: "L", colour: "Red", stock: 0, priceNgwee: 20_000 }, { size: "S", colour: "Black", stock: 2, priceNgwee: 26_000 }],
  variantSizes: ["M", "S"], variantColours: ["Red", "Black"] };
const sneaker = { title: "Sneakers", priceNgwee: 60_000, stock: 0, province: "Copperbelt", district: "Kitwe", fashion: { audience: "men", department: "footwear", productType: "Sneakers" },
  variants: [{ size: "8", stock: 0 }], variantSizes: [], variantColours: [] };
const romper = { title: "Romper", priceNgwee: 9_000, stock: 3, fashion: { audience: "babies", department: "clothing", productType: "Baby clothing" }, variantSizes: ["0-3M"], variantColours: ["White"] };

describe("fashion hub filters", () => {
  it("sections map to audiences and departments", () => {
    expect(matchFashion(dress, { section: "women" })).toBe(true); expect(matchFashion(dress, { section: "men" })).toBe(false);
    expect(matchFashion(sneaker, { section: "footwear" })).toBe(true); expect(matchFashion(romper, { section: "baby" })).toBe(true);
    expect(matchFashion(romper, { section: "children" })).toBe(false);
  });
  it("size and colour only match what's in stock", () => {
    expect(matchFashion(dress, { size: "M" })).toBe(true); expect(matchFashion(dress, { size: "L" })).toBe(false); // L is sold out
    expect(matchFashion(dress, { colour: "black" })).toBe(true); expect(matchFashion(dress, { colour: "Blue" })).toBe(false);
    expect(matchFashion(dress, { size: "S", colour: "Black" })).toBe(true);
    expect(matchFashion(dress, { size: "M", colour: "Black" })).toBe(false); // black only comes in S
  });
  it("brand, material, style, occasion, location, availability and deals", () => {
    expect(matchFashion(dress, { brand: "zara", material: "cot", style: "casual", occasion: "summer", province: "lusaka" })).toBe(true);
    expect(matchFashion(sneaker, { inStock: true })).toBe(false); expect(matchFashion(dress, { discounted: true })).toBe(true);
    expect(matchFashion(romper, { discounted: true })).toBe(false);
  });
  it("price uses the cheapest in-stock size after the discount", () => {
    expect(effectivePrice(dress)).toBe(22_500); // M at 25,000 less 10% (the 20,000 size is sold out)
    expect(matchFashion(dress, { maxPrice: 22_500 })).toBe(true); expect(matchFashion(dress, { maxPrice: 20_000 })).toBe(false);
  });
  it("facets count each listing once", () => {
    const f = facets([dress, sneaker, romper]);
    expect(f.sizes.find((x) => x.value === "M")?.n).toBe(1); expect(f.colours.map((x) => x.value)).toEqual(expect.arrayContaining(["Red", "Black", "White"]));
    expect(f.prices).toEqual({ min: 9_000, max: 60_000 });
  });
  it("unknown sections and odd input are ignored", () => {
    expect(cleanFilters({ section: "aliens", minPrice: "-5", sort: "x" })).toMatchObject({ section: undefined, minPrice: 0, sort: "newest" });
  });
});
