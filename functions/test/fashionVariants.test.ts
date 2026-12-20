import { describe, expect, it } from "vitest";
import { DEFAULT_SIZE_SYSTEMS, cleanSizeSystem, sizeSystems } from "../src/fashion/sizes";
import { chooseVariant, cleanVariants, moveVariantStock, variantId, variantLabel, variantSummary } from "../src/fashion/variants";

const S = DEFAULT_SIZE_SYSTEMS;
const sys = (id: string) => S.find((s) => s.id === id)!;

describe("size systems", () => {
  it("cover adult alpha, women's and men's numeric, children, babies and separate shoe tables with half sizes", () => {
    expect(sys("alpha").sizes).toEqual(expect.arrayContaining(["XXS", "XS", "S", "M", "L", "XL", "XXL", "3XL", "8XL", "S/M", "L/XL"]));
    expect(sys("women_us").sizes.slice(0, 4)).toEqual(["00", "0", "2", "4"]);
    for (const id of ["women_uk", "women_eu", "women_it", "women_fr", "women_petite", "women_plus", "men_waist", "men_waist_inseam", "men_collar", "men_chest", "men_suit"]) expect(sys(id).sizes.length).toBeGreaterThan(3);
    expect(sys("baby_months").sizes).toEqual(["Preemie", "Newborn", "0-3M", "3-6M", "6-9M", "9-12M", "12-18M", "18-24M"]);
    expect(sys("toddler").sizes).toEqual(["2T", "3T", "4T", "5T"]);
    expect(sys("kids_age").sizes[0]).toBe("2 yrs"); expect(sys("kids_age").sizes.at(-1)).toBe("16 yrs");
    expect(sys("shoe_uk_adult").sizes).toEqual(expect.arrayContaining(["6", "6.5", "7", "7.5", "8"]));
    expect(sys("shoe_us_men").sizes).not.toEqual(sys("shoe_us_women").sizes);
    expect(sys("shoe_uk_kids").audiences).not.toContain("men");
    expect(sys("shoe_eu_adult").sizes).toEqual(expect.arrayContaining(["36", "37", "38", "42"]));
    expect(sys("shoe_uk_adult").footCm?.["8"]).toBeGreaterThan(24);
  });
  it("admins add systems; custom and one-size can't be replaced", () => {
    const all = sizeSystems([{ id: "Brand X", label: "Brand X jeans", kind: "numeric", sizes: ["28", "30", "28"] }, { id: "custom", label: "x", kind: "alpha", sizes: ["A"] }]);
    expect(all.find((s) => s.id === "brand_x")?.sizes).toEqual(["28", "30"]);
    expect(all.find((s) => s.id === "custom")?.kind).toBe("custom");
    expect(cleanSizeSystem({ id: "x", label: "", sizes: ["1"] })).toBeNull();
  });
});

describe("variants", () => {
  const raw = [{ colour: "Black", sizeSystem: "alpha", size: "S", stock: 5 }, { colour: "Black", sizeSystem: "alpha", size: "M", stock: 0, priceNgwee: 26_000 }, { colour: "Red", sizeSystem: "alpha", size: "S", stock: 2, sku: "dress red s" }];
  it("each colour × size is its own line with SKU, optional price and stock", () => {
    const v = cleanVariants(raw, S);
    expect(v.map((x) => x.id)).toEqual(["black_alpha_s", "black_alpha_m", "red_alpha_s"]);
    expect(v[2].sku).toBe("DRESS-RED-S"); expect(v[1].priceNgwee).toBe(26_000); expect(v[0].priceNgwee).toBeNull();
    expect(variantSummary(v)).toMatchObject({ stock: 7, variantSizes: ["S"], variantColours: ["Black", "Red"], stockTracked: true });
  });
  it("refuses impossible input with a clear message", () => {
    expect(() => cleanVariants([{ sizeSystem: "alpha", size: "XXXL", stock: 1 }], S)).toThrow(/isn't a International/);
    expect(() => cleanVariants([{ sizeSystem: "nope", size: "M", stock: 1 }], S)).toThrow(/size system/);
    expect(() => cleanVariants([raw[0], raw[0]], S)).toThrow(/listed twice/);
    expect(() => cleanVariants([{ ...raw[0], sku: "A" }, { ...raw[2], sku: "a" }], S)).toThrow(/SKU A is used twice/);
    expect(() => cleanVariants([{ ...raw[0], stock: -1 }], S)).toThrow(/stock/);
    expect(cleanVariants([{ sizeSystem: "custom", size: "Free", stock: 1 }], S)[0].size).toBe("Free");
    expect(cleanVariants([{ sizeSystem: "one_size", stock: 3 }], S)[0].size).toBe("One size");
  });
  it("buyers can only choose an in-stock variant; its price is used", () => {
    const l = { title: "Summer dress", priceNgwee: 25_000, variants: cleanVariants(raw, S) };
    expect(chooseVariant(l, null, 1)).toMatchObject({ ok: false, problem: "Choose a size and colour for Summer dress." });
    expect(chooseVariant(l, "black_alpha_m", 1)).toMatchObject({ ok: false, problem: expect.stringMatching(/sold out/) });
    expect(chooseVariant(l, "red_alpha_s", 3)).toMatchObject({ ok: false, problem: "Only 2 of Summer dress in Red / S left." });
    expect(chooseVariant(l, "gone", 1)).toMatchObject({ ok: false });
    expect(chooseVariant(l, "black_alpha_s", 1)).toMatchObject({ ok: true, unitNgwee: 25_000 });
    expect(chooseVariant({ title: "Pot", priceNgwee: 900 }, null, 1)).toMatchObject({ ok: true, variant: null, unitNgwee: 900 });
    expect(chooseVariant({ title: "Pot", priceNgwee: 900 }, "x", 1)).toMatchObject({ ok: false });
  });
  it("stock moves on one variant only and never goes below zero", () => {
    const v = cleanVariants(raw, S);
    const m = moveVariantStock(v, "red_alpha_s", -3);
    expect(m.variants.find((x) => x.id === "red_alpha_s")!.stock).toBe(0); expect(m.shortfall).toBe(1);
    expect(m.variants.find((x) => x.id === "black_alpha_s")!.stock).toBe(5);
    expect(moveVariantStock(v, "nope", -1).found).toBe(false);
  });
  it("labels and stable ids", () => {
    expect(variantId("Navy Blue", "shoe_uk_adult", "7.5")).toBe("navy-blue_shoe-uk-adult_7-5");
    expect(variantLabel({ colour: "", size: "8" }, S, "shoe_uk_adult")).toBe("UK 8");
    expect(variantLabel({ colour: "Black", size: "M" })).toBe("Black / M");
  });
});
