import { describe, expect, it } from "vitest";
import {
  DEFAULT_GUARDIAN, canMoveIncident, configProblems, contactProblem, deviceMayClose, digitsDifferent, distressPinProblem, guardianOn, legacyStatus, levelAfterRaise,
  linkLive, locationPurgeBefore, maskPhone, mergeConfig, numbersFor, numbersLine, smsAllowance, sosContactSms, sosLocationSms, mapsLinkOf, staffMove,
} from "../src/guardian/model";
import {
  canMoveTrip, driverProblem, endOutcome, metres, mergeTrips, overdueAfterMin, passengerOptions, ridePriceProblems, tripFare, tripsOn, tripsProblems, type RideType, rideAreaOn, countriesWithRidesOn, driverClass, driverServesTier, vehiclePct, vehicleRide,
} from "../src/trips/model";

describe("Guardian incidents", () => {
  it("only moves forward; closed incidents stay closed", () => {
    expect(canMoveIncident("open", "acknowledged")).toBe(true);
    expect(canMoveIncident("escalated", "assigned")).toBe(true);
    expect(canMoveIncident("resolved", "open")).toBe(false);
    expect(canMoveIncident("false_alarm", "resolved")).toBe(false);
    expect(legacyStatus("open")).toBe("OPEN");
    expect(legacyStatus("resolved", "user_safe")).toBe("SAFE");
    expect(legacyStatus("false_alarm")).toBe("CLOSED");
  });
  it("silent and distress incidents can't be closed from the phone", () => {
    expect(deviceMayClose("sos")).toBe(true);
    expect(deviceMayClose("silent_sos")).toBe(false);
    expect(deviceMayClose("distress_pin")).toBe(false);
  });
  it("staff actions: escalation needs a higher level and a reason; closing needs a note", () => {
    const cur = { state: "open" as const, level: 2 as const };
    expect(staffMove(cur, "acknowledge")).toEqual({ state: "acknowledged", level: 2 });
    expect(staffMove(cur, "escalate", { level: 3 })).toBe("Say why it's being escalated.");
    expect(staffMove(cur, "escalate", { level: 2, reason: "weapon seen" })).toMatch(/higher level/);
    expect(staffMove(cur, "escalate", { level: 4, reason: "weapon seen" })).toEqual({ state: "escalated", level: 4 });
    expect(staffMove(cur, "resolve")).toMatch(/Describe/);
    expect(staffMove(cur, "false_alarm", { reason: "pocket press, spoke to user" })).toEqual({ state: "false_alarm", level: 2 });
    expect(staffMove({ state: "resolved", level: 2 }, "escalate", { level: 3, reason: "x y z" })).toBe("This incident is closed.");
    expect(staffMove({ state: "resolved", level: 2 }, "note", { reason: "follow-up call" })).toEqual({ state: "resolved", level: 2 });
    expect(staffMove(cur, "assign")).toMatch(/Choose who/);
    expect(staffMove(cur, "assign", { assignee: "ops@selo" })).toEqual({ state: "assigned", level: 2 });
    expect(staffMove({ state: "escalated", level: 3 }, "deescalate", { level: 2, reason: "user reached" })).toEqual({ state: "escalated", level: 2 });
  });
  it("SOS on top of a check-in or share becomes level 2", () => {
    expect(levelAfterRaise("trip_sos", 1)).toBe(2);
    expect(levelAfterRaise("journey_check", 1)).toBe(1);
    expect(levelAfterRaise("sos", 3)).toBe(3);
  });
});

describe("Guardian configuration (recommendations 3, 5, 6)", () => {
  it("is off by default, per country", () => {
    const c = mergeConfig(null);
    expect(c.enabled).toBe(false);
    expect(guardianOn(c, "ZM")).toBe(false);
    expect(guardianOn({ ...c, enabled: true, countries: { ZM: true } }, "ZM")).toBe(true);
    expect(guardianOn({ ...c, enabled: true, countries: { ZM: true } }, "ZW")).toBe(false);
  });
  it("Zambia's emergency numbers ship; other countries have none until an admin adds them", () => {
    const c = mergeConfig({});
    expect(numbersFor(c, "ZM").map((n) => n.number)).toEqual(["999", "991"]);
    expect(numbersFor(c, "ZW")).toEqual([]);
    expect(numbersLine([])).toBe("your local emergency number");
    expect(configProblems({ ...c, countries: { ZW: true } })).toContain("Add ZW's emergency numbers before switching Guardian on there.");
    expect(configProblems({ ...c, emergencyNumbers: { ZM: [{ label: "Police", number: "call us" }] } })[0]).toMatch(/isn't a phone number/);
    expect(configProblems(c)).toEqual([]);
  });
  it("SMS caps: per incident, per person per day and platform-wide, whichever is lowest", () => {
    const c = DEFAULT_GUARDIAN;
    expect(smsAllowance(c, { incident: 0, userToday: 0, platformToday: 0 }, 3)).toBe(3);
    expect(smsAllowance(c, { incident: 5, userToday: 0, platformToday: 0 }, 3)).toBe(1);
    expect(smsAllowance(c, { incident: 0, userToday: 11, platformToday: 0 }, 3)).toBe(1);
    expect(smsAllowance(c, { incident: 0, userToday: 0, platformToday: 2000 }, 3)).toBe(0);
    expect(configProblems({ ...c, sms: { ...c.sms, perIncident: 0 } })[0]).toMatch(/per incident/);
  });
  it("retention: nothing is purged until counsel's decision is recorded", () => {
    const now = Date.UTC(2026, 11, 9);
    expect(locationPurgeBefore(DEFAULT_GUARDIAN, now)).toBeNull();
    const c = mergeConfig({ retention: { ...DEFAULT_GUARDIAN.retention, confirmedAt: now, locationDays: 30 } });
    expect(locationPurgeBefore(c, now)).toBe(now - 30 * 86_400_000);
  });
  it("tracking links: live while open, for a set time after closing, never once revoked", () => {
    const now = 1_000_000_000;
    const c = DEFAULT_GUARDIAN;
    expect(linkLive({ state: "open" }, c, now)).toBe(true);
    expect(linkLive({ state: "open", linkRevoked: true }, c, now)).toBe(false);
    expect(linkLive({ state: "resolved", closedAtMs: now - 3_600_000 }, c, now)).toBe(true);
    expect(linkLive({ state: "resolved", closedAtMs: now - 25 * 3_600_000 }, c, now)).toBe(false);
    expect(linkLive({ status: "CLOSED" }, c, now)).toBe(false);
  });
});

describe("Guardian contacts and the distress PIN (recommendation 4)", () => {
  it("up to three contacts, never your own number, no duplicates", () => {
    expect(contactProblem({ name: "Mum", phone: "+260971111111", relation: "parent" }, [], "+260972222222")).toBeNull();
    expect(contactProblem({ name: "Me", phone: "+260972222222", relation: "other" }, [], "+260972222222")).toMatch(/someone else/);
    expect(contactProblem({ name: "Mum", phone: "+260971111111" }, [{ phone: "+260971111111" }], null)).toMatch(/already/);
    expect(contactProblem({ name: "D", phone: "+260971111114" }, [{ phone: "1" }, { phone: "2" }, { phone: "3" }], null)).toMatch(/Enter the contact's name/);
    expect(contactProblem({ name: "Dad", phone: "+260971111114" }, [{ phone: "1" }, { phone: "2" }, { phone: "3" }], null)).toMatch(/up to 3/);
    expect(contactProblem({ name: "Dad", phone: null }, [], null)).toMatch(/valid mobile/);
  });
  it("the distress PIN must differ from the login PIN by at least two digits", () => {
    expect(distressPinProblem("12a4", false, 4)).toMatch(/4 to 6 digits/);
    expect(distressPinProblem("1234", true, 0)).toMatch(/different/);
    expect(digitsDifferent("1234", "1235")).toBe(1);
    expect(distressPinProblem("1235", false, digitsDifferent("1235", "1234"))).toMatch(/two digits/);
    expect(distressPinProblem("4321", false, digitsDifferent("4321", "1234"))).toBeNull();
  });
  it("SOS SMS names the trip driver and plate and the country's numbers", () => {
    const s = sosContactSms("Bupe", "+260971111111", "https://x/s/abc", [{ label: "Police", number: "999" }], { driver: "Chanda", plate: "ABC 1234" });
    expect(s).toContain("on a trip with Chanda, plate ABC 1234");
    expect(s).toContain("Police 999");
    expect(maskPhone("+260971234567")).toBe("+260971•••67");
  });
  it("SOS SMS carries a Google Maps link for the exact saved position, then the live page", () => {
    const maps = mapsLinkOf({ lat: -15.416712, lng: 28.283301 });
    expect(maps).toBe("https://maps.google.com/?q=-15.416712,28.283301");
    const s = sosContactSms("Bupe", "", "https://x/s/abc", [], null, maps);
    expect(s).toContain("Location: https://maps.google.com/?q=-15.416712,28.283301 Live updates: https://x/s/abc");
    expect(sosContactSms("Bupe", "", "https://x/s/abc", [], null, null)).toContain("Location not available yet. Live page: https://x/s/abc");
    expect(sosLocationSms("Bupe", maps!, "https://x/s/abc")).toContain(maps!);
    for (const bad of [null, {}, { lat: null, lng: 28 }, { lat: 0, lng: 0 }, { lat: 95, lng: 28 }, { lat: "x", lng: 1 }]) expect(mapsLinkOf(bad as any)).toBeNull();
  });
});

const RIDES: RideType[] = mergeTrips({ rides: { ZM: [
  { id: "comfort", baseFee: 30, perKm: 10, minFee: 45, seats: 6 },
  { id: "bike", baseFee: 10, perKm: 4, minFee: 15, seats: 1 }, // motorbike rides are gone: dropped on load
  { id: "ordinary", baseFee: 20, perKm: 7, minFee: 30, seats: 4 },
  { id: "luxury", baseFee: 50, perKm: 14, minFee: 80, seats: 4, active: false },
] } as any }).rides.ZM;

describe("Passenger trips (recommendation 1)", () => {
  it("are off by default per country", () => {
    const c = mergeTrips(null);
    expect(tripsOn(c, "ZM")).toBe(false);
    expect(tripsOn({ ...c, enabled: true, countries: { ZM: true } }, "ZM")).toBe(true);
  });
  it("each ride type has its own price: minimum, then base + km × rate; driver gets fare less platform and Social Fund", () => {
    const ordinary = RIDES.find((r) => r.id === "ordinary")!;
    expect(tripFare(ordinary, 1, 5)).toEqual({ fareNgwee: 3000, platformFeeNgwee: 240, socialFundNgwee: 150, driverEarningsNgwee: 2610 });
    const f = tripFare(ordinary, 10, 5);
    expect(f.fareNgwee).toBe(9000);
    expect(f.platformFeeNgwee + f.socialFundNgwee + f.driverEarningsNgwee).toBe(f.fareNgwee);
  });
  it("ride types are people carriers only: Ordinary, Comfort, Luxury (no motorbikes); old saloon/SUV prices carry over", () => {
    expect(RIDES.map((r) => r.id)).toEqual(["ordinary", "comfort", "luxury"]);
    expect(RIDES.every((r) => !r.vehicles.includes("Motorbike"))).toBe(true);
    expect(RIDES.find((r) => r.id === "luxury")!.vehicles).toEqual(["Car", "SUV"]);
    // goods vehicles and unknown ids are dropped
    expect(mergeTrips({ rides: { ZM: [{ id: "truck", baseFee: 1, perKm: 1, minFee: 1 }, { id: "pickup" }] } } as any).rides.ZM).toEqual([]);
    const legacy = mergeTrips({ rides: { ZM: [{ id: "saloon", label: "Saloon car", baseFee: 20, perKm: 7, minFee: 30 }, { id: "suv", baseFee: 30, perKm: 10, minFee: 45 }] } } as any).rides.ZM;
    expect(legacy.map((r) => [r.id, r.label])).toEqual([["ordinary", "Ordinary"], ["comfort", "Comfort"]]);
  });
  it("Ordinary < Comfort < Luxury at every distance", () => {
    const all = RIDES.map((r) => ({ ...r, active: true }));
    for (const km of [0.5, 2, 5, 12, 40]) {
      const f = passengerOptions(all, km, 5).map((o) => o.fareNgwee);
      for (let i = 1; i < f.length; i++) expect(f[i]).toBeGreaterThan(f[i - 1]);
    }
    expect(ridePriceProblems(all)).toEqual([]);
    const flat = RIDES.map((r) => r.id === "comfort" ? { ...r, baseFee: 20, perKm: 7, minFee: 30 } : r);
    expect(ridePriceProblems(flat).join()).toMatch(/Comfort must cost more than Ordinary/);
    const crossing = RIDES.map((r) => r.id === "comfort" ? { ...r, perKm: 5 } : r);
    expect(ridePriceProblems(crossing).join()).toMatch(/Comfort must cost more than Ordinary/);
  });
  it("options: active types with enough seats, cheapest first; a country needs prices before switching on", () => {
    // Passengers choose Ordinary or Luxury; a saved Comfort price is no longer offered.
    expect(passengerOptions(RIDES, 5, 5).map((o) => o.categoryId)).toEqual(["ordinary"]); // Luxury is off in this set
    expect(passengerOptions(RIDES.map((r) => ({ ...r, active: true })), 5, 5).map((o) => o.categoryId)).toEqual(["ordinary", "luxury"]);
    expect(passengerOptions(RIDES, 5, 5, 5)).toEqual([]);
    expect(passengerOptions(RIDES, 5, 5, 7)).toEqual([]);
    expect(tripsProblems(mergeTrips(null), "ZM").join()).toMatch(/at least one ride type/);
    expect(tripsProblems(mergeTrips({ rides: { ZM: RIDES } } as any), "ZM")).toEqual([]);
  });
  it("location switches: the most specific area wins, master switch off means off everywhere", () => {
    const c = mergeTrips({ enabled: true, countries: { ZM: true }, areas: { "city:ndola": false, "zone:kansenshi": true, "bad key": true } } as any);
    expect(Object.keys(c.areas)).toEqual(["city:ndola", "zone:kansenshi"]);
    expect(rideAreaOn(c, ["zone:kabulonga", "city:lusaka", "province:lusaka", "country:ZM"])).toBe(true);   // country on
    expect(rideAreaOn(c, ["zone:itawa", "city:ndola", "province:copperbelt", "country:ZM"])).toBe(false);   // city off
    expect(rideAreaOn(c, ["zone:kansenshi", "city:ndola", "province:copperbelt", "country:ZM"])).toBe(true); // zone on inside an off city
    expect(rideAreaOn({ ...c, enabled: false }, ["zone:kansenshi", "city:ndola", "country:ZM"])).toBe(false);
    const cityOnly = mergeTrips({ enabled: true, areas: { "city:lusaka": true } } as any);
    expect(rideAreaOn(cityOnly, ["city:lusaka", "country:ZM"])).toBe(true);
    expect(rideAreaOn(cityOnly, ["city:kitwe", "country:ZM"])).toBe(false);
    expect(countriesWithRidesOn(cityOnly, { "city:lusaka": "ZM" })).toEqual(["ZM"]);
    expect(tripsOn(cityOnly, "ZM", { "city:lusaka": "ZM" })).toBe(true);
  });
  it("drivers: a class serves itself and below; motorbikes never carry passengers; drivers who opted out get none", () => {
    expect(driverClass({ vehicle: "Car" })).toBe("ordinary");
    expect(driverClass({ vehicle: "SUV" })).toBe("ordinary"); // Luxury is chosen, never implied
    expect(driverClass({ vehicle: "Car", passengerClass: "luxury" })).toBe("luxury");
    expect(driverServesTier({ vehicle: "Car", passengerClass: "luxury" }, "ordinary")).toBe(true);
    expect(driverServesTier({ vehicle: "Car" }, "comfort")).toBe(true); // earlier Comfort bookings: any Ordinary driver
    expect(driverServesTier({ vehicle: "Car" }, "luxury")).toBe(false);
    expect(driverServesTier({ vehicle: "Motorbike" }, "bike")).toBe(false);
    expect(driverServesTier({ vehicle: "Motorbike", passengerClass: "luxury" }, "ordinary")).toBe(false);
    expect(driverProblem({ accountStatus: "ACTIVE", kycStatus: "VERIFIED", vehicle: "Motorbike", countryCode: "ZM" },
      { countryCode: "ZM", passengerUid: "p1", categoryVehicles: [], categoryId: "ordinary" }, "d1", 0)).toMatch(/needs a Car/);
    expect(driverServesTier({ vehicle: "Van", passengerClass: "luxury" }, "luxury")).toBe(false);
    expect(driverServesTier({ vehicle: "SUV" }, "suv")).toBe(true); // legacy trip id
    const ok = { accountStatus: "ACTIVE", kycStatus: "VERIFIED", vehicle: "Car", countryCode: "ZM" };
    const trip = { countryCode: "ZM", passengerUid: "p1", categoryVehicles: [], categoryId: "comfort" };
    expect(driverProblem(ok, trip, "d1", 0)).toBeNull();
    expect(driverProblem(ok, { ...trip, categoryId: "luxury" }, "d1", 0)).toMatch(/Luxury/);
    expect(driverProblem({ ...ok, passengerClass: "comfort" }, trip, "d1", 0)).toBeNull();
    expect(driverProblem({ ...ok, passengerClass: "comfort", services: { passenger: false } }, trip, "d1", 0)).toMatch(/carry passengers/);
  });
  it("states only move forward; a driver withdrawing returns the trip to searching", () => {
    expect(canMoveTrip("SEARCHING", "DRIVER_ASSIGNED")).toBe(true);
    expect(canMoveTrip("DRIVER_ASSIGNED", "SEARCHING")).toBe(true);
    expect(canMoveTrip("IN_PROGRESS", "CANCELLED")).toBe(false);
    expect(canMoveTrip("COMPLETED", "IN_PROGRESS")).toBe(false);
    expect(canMoveTrip("PENDING_PAYMENT", "IN_PROGRESS")).toBe(false);
  });
  it("only ID-verified drivers with a matching vehicle and nothing else on board", () => {
    const trip = { countryCode: "ZM", passengerUid: "p1", categoryVehicles: ["Car"] };
    const ok = { accountStatus: "ACTIVE", kycStatus: "VERIFIED", vehicle: "Car", countryCode: "ZM" };
    expect(driverProblem(ok, trip, "d1", 0)).toBeNull();
    expect(driverProblem({ ...ok, kycStatus: "PENDING" }, trip, "d1", 0)).toMatch(/ID-verified/);
    expect(driverProblem({ ...ok, vehicle: "Motorbike" }, trip, "d1", 0)).toMatch(/needs a Car/);
    expect(driverProblem(ok, trip, "p1", 0)).toMatch(/own trip/);
    expect(driverProblem(ok, trip, "d1", 1)).toMatch(/Finish your current/);
    expect(driverProblem({ ...ok, countryCode: "ZW" }, trip, "d1", 0)).toMatch(/another country/);
  });
  it("ends at the destination → completed; elsewhere → the passenger confirms", () => {
    const c = mergeTrips(null);
    const drop = { lat: -15.4167, lng: 28.2833 };
    expect(Math.round(metres(drop, { lat: -15.4167, lng: 28.2933 }))).toBeGreaterThan(1000);
    expect(endOutcome(c, { lat: -15.4168, lng: 28.2834 }, drop)).toBe("COMPLETED");
    expect(endOutcome(c, { lat: -15.43, lng: 28.30 }, drop)).toBe("AWAITING_CONFIRMATION");
    expect(endOutcome(c, null, drop)).toBe("AWAITING_CONFIRMATION");
  });
  it("Guardian checks in when a trip runs far past its estimate", () => {
    const c = mergeTrips(null);
    expect(overdueAfterMin(c, 10)).toBe(30);   // eta + 20 beats eta × 2
    expect(overdueAfterMin(c, 40)).toBe(80);   // eta × 2
  });
});

describe("car types (v7.40)", () => {
  const base = mergeTrips({ rides: { ZM: RIDES }, vehiclePricePct: { ZM: { Car: 100, SUV: 125, Van: 140, Motorbike: 50 }, zm: { Car: 1 } } } as any);
  it("each car type has its own price: the ride type's rates × the car type's %", () => {
    expect(base.vehiclePricePct).toEqual({ ZM: { Car: 100, SUV: 125, Van: 140 } }); // motorbikes and bad country codes dropped
    const ord = base.rides.ZM.find((r) => r.id === "ordinary")!;
    expect(vehiclePct(base, "ZM", "SUV")).toBe(125);
    expect(vehiclePct(base, "MW", "SUV")).toBe(100);
    const car = tripFare(vehicleRide(ord, vehiclePct(base, "ZM", "Car")), 10, 5), suv = tripFare(vehicleRide(ord, 125), 10, 5), van = tripFare(vehicleRide(ord, 140), 10, 5);
    expect(car.fareNgwee).toBe(9000);
    expect(suv.fareNgwee).toBe(11250);
    expect(van.fareNgwee).toBe(12600);
    expect(suv.platformFeeNgwee + suv.socialFundNgwee + suv.driverEarningsNgwee).toBe(suv.fareNgwee);
    expect(vehicleRide(ord, 100)).toBe(ord);
  });
  it("car type prices must stay within 50–300%", () => {
    expect(tripsProblems(base, "ZM")).toEqual([]);
    expect(tripsProblems(mergeTrips({ rides: { ZM: RIDES }, vehiclePricePct: { ZM: { SUV: 400 } } } as any), "ZM").join()).toMatch(/SUV price must be 50–300%/);
  });
});
