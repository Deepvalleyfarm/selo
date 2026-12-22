/** Default ride prices from the vehicle tariff ("Activate default pricing"). */
import { describe, expect, it } from "vitest";
import { defaultRides, effectiveRides, ridePriceProblems, tripFare, tripsProblems, mergeTrips } from "../src/trips/model";
import { proposedSet } from "../src/tariffs";

describe("default ride prices", () => {
  const set = proposedSet();
  it("Ordinary = the Car tariff, Comfort = the SUV tariff, both valid; Luxury stays off", () => {
    const r = defaultRides(set);
    const car = set.categories.find((c) => c.id === "car")!, suv = set.categories.find((c) => c.id === "suv")!;
    expect(r.map((x) => x.id)).toEqual(["ordinary", "comfort"]);
    expect(r[0]).toMatchObject({ baseFee: car.baseFee, perKm: car.perKm, minFee: car.minFee, platformPct: car.platformPct, active: true });
    expect(r[1]).toMatchObject({ baseFee: suv.baseFee, perKm: suv.perKm, minFee: suv.minFee });
    expect(ridePriceProblems(r)).toEqual([]);
    expect(tripFare(r[0], 5, 5).fareNgwee).toBe(Math.round(Math.max(car.minFee, car.baseFee + 5 * car.perKm) * 100));
  });
  it("saved ride prices always win; other countries need their own", () => {
    const c = mergeTrips({ rides: {} });
    expect(effectiveRides(c, "ZM", set).fromTariff).toBe(true);
    expect(effectiveRides(c, "MW", set).rides).toEqual([]);
    const saved = mergeTrips({ rides: { ZM: [{ id: "ordinary", baseFee: 15, perKm: 5, minFee: 30, platformPct: 8, seats: 4, active: true }] as any } });
    expect(effectiveRides(saved, "ZM", set)).toMatchObject({ fromTariff: false, rides: [{ baseFee: 15 }] });
  });
  it("switching Zambia's rides on no longer needs prices typed in first", () => {
    const c = mergeTrips({ enabled: true, countries: { ZM: true }, rides: {} });
    expect(tripsProblems(c, "ZM", set)).toEqual([]);
    expect(tripsProblems(c, "MW", set)[0]).toMatch(/Set at least one ride type/);
    expect(defaultRides(null)).toEqual([]);
  });
});
