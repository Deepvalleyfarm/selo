import { describe, expect, it } from "vitest";
import { areaBreakdown, cleanSpecs, parseDimensions } from "../src/realestate/core";

describe("plot dimensions → area", () => {
  it("reads the ways people write dimensions", () => {
    expect(parseDimensions("70mx50m")).toMatchObject({ lengthM: 70, widthM: 50, m2: 3500, text: "70 m × 50 m" });
    expect(parseDimensions("70 x 50")?.m2).toBe(3500);
    expect(parseDimensions("70m by 50m")?.m2).toBe(3500);
    expect(parseDimensions("70 × 50 m")?.m2).toBe(3500);
    expect(parseDimensions("30.5 X 20")?.m2).toBe(610);
    expect(parseDimensions("100ft x 50ft")?.m2).toBe(464.52);
    for (const bad of ["70", "x 50", "0 x 50", "seventy by fifty", ""]) expect(parseDimensions(bad)).toBeNull();
  });

  it("shows the area in m², acres and hectares", () => {
    expect(areaBreakdown(3500)).toMatchObject({ m2: 3500, acres: 0.865, hectares: 0.35, text: "3,500 m² · 0.86 acres · 0.35 ha" });
    expect(areaBreakdown(4046.8564224).text).toBe("4,046.86 m² · 1 acre · 0.41 ha");
  });

  it("an area field can be given as dimensions; land fills its area from the dimensions", () => {
    const r = cleanSpecs("RESIDENTIAL", { bedrooms: 3, bathrooms: 2, plotSize: { dims: "70mx50m", unit: "acre" } });
    expect(r.problems).toEqual([]);
    expect(r.specs.plotSize).toEqual({ value: 0.86, unit: "acre", m2: 3500, dims: { lengthM: 70, widthM: 50, text: "70 m × 50 m" } });
    expect(cleanSpecs("RESIDENTIAL", { bedrooms: 3, bathrooms: 2, plotSize: { dims: "big", unit: "m2" } }).problems[0]).toMatch(/70m x 50m/);
    const land = cleanSpecs("LAND", { dimensions: "100 x 40", landUse: "Residential", tenure: "Title deed (freehold)" });
    expect(land.specs.landArea).toMatchObject({ value: 4000, unit: "m2", m2: 4000 });
    expect(land.problems.join(" ")).not.toMatch(/land area/);
  });
});
