/** Default ride prices from the vehicle tariff ("Activate default pricing"). */
import { describe, expect, it } from "vitest";
import { defaultRides, effectiveRides, ridePriceProblems, tripFare, tripsProblems, mergeTrips } from "../src/trips/model";
import { proposedSet } from "../src/tariffs";

describe("default ride prices", () => {
  const set = proposedSet();
  it("Ordinary = the Car tariff, Luxury = the SUV tariff, both valid; Comfort is no longer offered", () => {
    const r = defaultRides(set);
    const car = set.categories.find((c) => c.id === "car")!, suv = set.categories.find((c) => c.id === "suv")!;
    expect(r.map((x) => x.id)).toEqual(["ordinary", "luxury"]);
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

import { chargedApproachKm, inReach, mergeReach } from "../src/mobility/reach";
import { bodyServes, cleanBodyType, cleanOperator, parcelJobProblem, mergeMobility } from "../src/mobility/model";

describe("pickup reach: 2 km limit, approach charged up to 2 km", () => {
  const r = mergeReach(undefined);
  it("defaults to on, 2 km and 2 km; settings are bounded", () => {
    expect(r).toEqual({ on: true, maxKm: 2, chargeMaxKm: 2 });
    expect(mergeReach({ maxKm: 100, chargeMaxKm: 50 })).toEqual({ on: true, maxKm: 20, chargeMaxKm: 20 });
    expect(mergeReach({ maxKm: 1.5, chargeMaxKm: 3 }).chargeMaxKm).toBe(1.5); // never charge beyond the reach
    expect(mergeMobility({}).pickupReach).toEqual(r);
  });
  it("only drivers within 2 km; unknown position isn't in reach", () => {
    expect(inReach(1.99, r)).toBe(true);
    expect(inReach(2, r)).toBe(true);
    expect(inReach(2.01, r)).toBe(false);
    expect(inReach(null, r)).toBe(false);
    expect(inReach(null, { ...r, on: false })).toBe(true);
  });
  it("charges the approach up to 2 km and nothing beyond; the cap when nobody is placed yet", () => {
    expect(chargedApproachKm(0.84, r)).toBe(0.8);
    expect(chargedApproachKm(1.5, r)).toBe(1.5);
    expect(chargedApproachKm(3.7, r)).toBe(2);
    expect(chargedApproachKm(null, r)).toBe(2);
    expect(chargedApproachKm(1.5, { ...r, on: false })).toBe(0);
    // The fare is for approach + trip: a 5 km trip with the driver 1.5 km away is priced as 6.5 km.
    const ride = { id: "ordinary", label: "Ordinary", baseFee: 20, perKm: 7, minFee: 30, platformPct: 8, vehicles: ["Car"], active: true };
    expect(tripFare(ride, 5 + chargedApproachKm(1.5, r), 5).fareNgwee).toBe(Math.round((20 + 6.5 * 7) * 100));
    expect(tripFare(ride, 5 + chargedApproachKm(9, r), 5).fareNgwee).toBe(Math.round((20 + 7 * 7) * 100));
  });
});

describe("vans and trucks: tonnage and body type", () => {
  const mob = mergeMobility({});
  const truck = (operator: any) => ({ vehicle: "Medium truck", countryCode: "ZM", accountStatus: "ACTIVE", kycStatus: "VERIFIED",
    serviceApprovals: { cargo: { status: "APPROVED" } }, operator: { licenceClass: "C", licenceExpiryMs: Date.now() + 9e10, ...operator } });
  it("records tonnes as kg and the body type", () => {
    expect(cleanOperator({ capacityTonnes: 1.5, bodyType: "refrigerated" }, Date.now()).out).toMatchObject({ capacityKg: 1500, bodyType: "REFRIGERATED" });
    expect(cleanOperator({ capacityKg: 800, bodyType: "normal" }, Date.now()).out).toMatchObject({ capacityKg: 800, bodyType: "OPEN" });
    expect(cleanBodyType("tanker")).toBeNull();
  });
  it("body: normal loads on any body; container needs container or refrigerated; refrigerated needs refrigerated", () => {
    expect(bodyServes("OPEN", "OPEN")).toBe(true);
    expect(bodyServes("OPEN", "CONTAINER")).toBe(false);
    expect(bodyServes("REFRIGERATED", "CONTAINER")).toBe(true);
    expect(bodyServes("CONTAINER", "REFRIGERATED")).toBe(false);
    expect(bodyServes("CONTAINER", null)).toBe(true);
  });
  it("a cargo job goes only to a truck with enough tonnage and the right body", () => {
    const job = { weightBand: "1–3 t", cargo: true };
    expect(parcelJobProblem(truck({ capacityKg: 5000, bodyType: "OPEN" }) as any, job, mob, Date.now())).toBeNull();
    expect(parcelJobProblem(truck({ capacityKg: 2500, bodyType: "OPEN" }) as any, job, mob, Date.now())).toMatch(/takes up to 2.5 t/);
    expect(parcelJobProblem(truck({ capacityKg: 5000, bodyType: "OPEN" }) as any, { ...job, bodyType: "REFRIGERATED" }, mob, Date.now())).toMatch(/refrigerated/);
    expect(parcelJobProblem(truck({ capacityKg: 5000, bodyType: "REFRIGERATED" }) as any, { ...job, bodyType: "REFRIGERATED" }, mob, Date.now())).toBeNull();
    expect(parcelJobProblem(truck({ capacityKg: 5000 }) as any, { ...job, bodyType: "CONTAINER" }, mob, Date.now())).toMatch(/container/); // no body recorded = normal
  });
});
