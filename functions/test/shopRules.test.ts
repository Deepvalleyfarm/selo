import { describe, expect, it } from "vitest";
import { shopKind, shopProblem } from "../src/shopRules";

describe("Shop vs Cars & Property", () => {
  it("whole cars and property belong to Cars & Property", () => {
    expect(shopKind({ title: "Toyota Corolla 2015 for sale, automatic", priceNgwee: 12_500_000 })).toBe("car");
    expect(shopKind({ title: "Honda Fit hatchback", priceNgwee: 9_000_000 })).toBe("car");
    expect(shopKind({ title: "3 bedroom house for rent in Woodlands", priceNgwee: 800_000 })).toBe("property");
    expect(shopKind({ title: "Plot for sale in Chongwe", priceNgwee: 15_000_000 })).toBe("property");
    expect(shopKind({ title: "Anything", category: "Real Estate" })).toBe("property");
    expect(shopProblem({ title: "Nissan X-Trail SUV for sale", priceNgwee: 20_000_000 })).toMatch(/car dealer/);
  });
  it("parts, accessories and ordinary products stay in Shop", () => {
    expect(shopKind({ title: "Toyota Corolla brake pads", category: "Vehicles & parts", priceNgwee: 45_000 })).toBe("shop");
    expect(shopKind({ title: "Honda Fit headlights pair", priceNgwee: 2_500_000 })).toBe("shop");
    expect(shopKind({ title: "Toy car for kids", priceNgwee: 15_000 })).toBe("shop");
    expect(shopKind({ title: "Ankara flare dress", category: "Fashion", priceNgwee: 45_000 })).toBe("shop");
    expect(shopKind({ title: "House paint 20 litres", category: "Hardware", priceNgwee: 90_000 })).toBe("shop");
    expect(shopKind({ title: "Bedroom curtains", category: "Home", priceNgwee: 30_000 })).toBe("shop");
    expect(shopProblem({ title: "Grey running sneakers", category: "Fashion", priceNgwee: 60_000 })).toBeNull();
  });
});
