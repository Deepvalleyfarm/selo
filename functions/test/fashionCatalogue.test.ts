import { describe, expect, it } from "vitest";
import { COLOUR_PALETTE, DEFAULT_SIZE_SYSTEMS, suggestSystems, TYPE_SYSTEMS } from "../src/fashion/sizes";
import { FASHION_TYPES } from "../src/fashion/ai-rules";

describe("preset sizes and colours for sellers", () => {
  it("every product type has suggested size systems, and every suggestion exists", () => {
    const ids = new Set(DEFAULT_SIZE_SYSTEMS.map((s) => s.id));
    for (const t of Object.values(FASHION_TYPES).flat()) expect(TYPE_SYSTEMS[t], t).toBeTruthy();
    for (const [t, list] of Object.entries(TYPE_SYSTEMS)) for (const id of list) expect(ids.has(id), `${t}: ${id}`).toBe(true);
    expect(new Set(DEFAULT_SIZE_SYSTEMS.map((s) => s.id)).size).toBe(DEFAULT_SIZE_SYSTEMS.length);
  });
  it("suggestions follow who the product is for", () => {
    const S = DEFAULT_SIZE_SYSTEMS;
    expect(suggestSystems(S, "Dresses", "women", "clothing").slice(0, 3)).toEqual(["women_uk", "women_us", "women_eu"]);
    expect(suggestSystems(S, "Dresses", "girls", "clothing")[0]).toBe("kids_age");
    expect(suggestSystems(S, "Jeans & denim", "men", "clothing")[0]).toBe("men_waist_inseam");
    expect(suggestSystems(S, "Jeans & denim", "women", "clothing")[0]).toBe("women_waist");
    expect(suggestSystems(S, "Sneakers", "boys", "footwear")[0]).toBe("shoe_uk_kids");
    expect(suggestSystems(S, "Sneakers", "men", "footwear")).toEqual(expect.arrayContaining(["shoe_uk_adult", "shoe_us_men"]));
    expect(suggestSystems(S, "Sneakers", "men", "footwear")).not.toContain("shoe_us_women");
    expect(suggestSystems(S, "Baby clothing", "babies", "clothing")[0]).toBe("baby_months");
    expect(suggestSystems(S, "Underwear & lingerie", "women", "clothing")).toContain("bra_uk");
    expect(suggestSystems(S, "Unknown type", null, "footwear").every((id) => S.find((s) => s.id === id)!.kind === "shoe")).toBe(true);
  });
  it("the colour palette has unique names and valid swatches", () => {
    expect(new Set(COLOUR_PALETTE.map((c) => c.name.toLowerCase())).size).toBe(COLOUR_PALETTE.length);
    for (const c of COLOUR_PALETTE) if (c.hex) expect(c.hex).toMatch(/^#[0-9A-F]{6}$/);
    expect(COLOUR_PALETTE.length).toBeGreaterThan(50);
  });
  it("bra and children's letter sizes are generated as printed", () => {
    expect(DEFAULT_SIZE_SYSTEMS.find((s) => s.id === "bra_uk")!.sizes).toContain("34B");
    expect(DEFAULT_SIZE_SYSTEMS.find((s) => s.id === "kids_alpha")!.sizes[0]).toBe("XS (4-5 yrs)");
  });
});
