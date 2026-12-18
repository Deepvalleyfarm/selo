import { describe, expect, it } from "vitest";
import {
  DEFAULT_MOBILITY, addReliability, afterVehicleChange, approvalOf, approvalProblems, categoryTakes, cleanDims, cleanOperator, loadProblem, mergeMobility,
  nextExpiry, operatorTypeOf, parcelJobProblem, reliabilityScore, requestServices, requirementsFor, serviceProblem,
} from "../src/mobility/model";
import { authorisedRides, canMoveTrip, driverProblem, payProblem, type RideType } from "../src/trips/model";

const NOW = Date.UTC(2026, 11, 1);
const YEAR = 365 * 86_400_000;
const C = DEFAULT_MOBILITY;
const ok = (vehicle: string, extra: Record<string, unknown> = {}) => ({ accountStatus: "ACTIVE", kycStatus: "VERIFIED", vehicle, countryCode: "ZM",
  serviceApprovals: { passenger: { status: "APPROVED" as const }, parcels: { status: "APPROVED" as const }, cargo: { status: "APPROVED" as const } }, ...extra });

describe("pay-at-boarding state machine", () => {
  it("a boarding trip can't start before a confirmed payment", () => {
    expect(canMoveTrip("DRIVER_ARRIVED", "IN_PROGRESS", "BOARDING")).toBe(false);
    expect(canMoveTrip("DRIVER_ARRIVED", "AWAITING_PAYMENT", "BOARDING")).toBe(true);
    expect(canMoveTrip("AWAITING_PAYMENT", "IN_PROGRESS", "BOARDING")).toBe(false);
    expect(canMoveTrip("AWAITING_PAYMENT", "PAYMENT_CONFIRMED", "BOARDING")).toBe(true);
    expect(canMoveTrip("PAYMENT_CONFIRMED", "IN_PROGRESS", "BOARDING")).toBe(true);
    expect(canMoveTrip("PENDING_PAYMENT", "SEARCHING", "BOARDING")).toBe(false);
  });
  it("legacy trips (paid at booking) keep their flow and never enter the boarding states", () => {
    expect(canMoveTrip("DRIVER_ARRIVED", "IN_PROGRESS")).toBe(true);
    expect(canMoveTrip("DRIVER_ARRIVED", "AWAITING_PAYMENT")).toBe(false);
    expect(canMoveTrip("PENDING_PAYMENT", "SEARCHING")).toBe(true);
  });
  it("payment is allowed only after the PIN, one in flight at a time", () => {
    expect(payProblem({ payAt: "BOARDING", status: "DRIVER_ARRIVED" }, NOW)).toMatch(/once your driver has arrived/);
    expect(payProblem({ payAt: "BOARDING", status: "AWAITING_PAYMENT", paymentStatus: "DUE" }, NOW)).toBeNull();
    expect(payProblem({ payAt: "BOARDING", status: "AWAITING_PAYMENT", paymentStatus: "PENDING", payRequestedAtMs: NOW - 10_000 }, NOW)).toMatch(/being processed/);
    expect(payProblem({ payAt: "BOARDING", status: "AWAITING_PAYMENT", paymentStatus: "PENDING", payRequestedAtMs: NOW - 300_000 }, NOW)).toBeNull();
    expect(payProblem({ payAt: "BOARDING", status: "PAYMENT_CONFIRMED" }, NOW)).toMatch(/already paid/);
    expect(payProblem({ status: "SEARCHING" }, NOW)).toMatch(/paid when it was booked/);
  });
});

describe("operator types and the vehicle permission matrix", () => {
  it("maps vehicles to operator types", () => {
    expect(operatorTypeOf("Bicycle")).toBe("CYCLIST");
    expect(operatorTypeOf("On foot")).toBe("CYCLIST");
    expect(operatorTypeOf("Motorbike")).toBe("MOTORCYCLE");
    expect(operatorTypeOf("SUV")).toBe("CAR");
    expect(operatorTypeOf("Pickup")).toBe("VAN");
    expect(operatorTypeOf("Heavy truck")).toBe("TRUCK");
    expect(operatorTypeOf("Boat")).toBeNull();
  });
  it("cyclists, motorcycles, vans and trucks carry no passengers by default; cars do", () => {
    expect(serviceProblem(ok("Car"), "passenger", C, NOW)).toBeNull();
    expect(serviceProblem(ok("Motorbike"), "passenger", C, NOW)).toMatch(/can't carry passengers/);
    expect(serviceProblem(ok("Van"), "passenger", C, NOW)).toMatch(/can't carry passengers/);
    expect(serviceProblem(ok("Small truck"), "passenger", C, NOW)).toMatch(/can't carry passengers/);
    expect(serviceProblem(ok("Bicycle"), "passenger", C, NOW)).toMatch(/don't offer passenger/);
    const zm = mergeMobility({ passengerVehicles: { ZM: ["Car", "SUV", "Motorbike", "Bicycle", "Van"] } });
    expect(zm.passengerVehicles.ZM).toEqual(["Car", "SUV", "Van"]); // never motorbikes or bicycles
    expect(serviceProblem(ok("Motorbike"), "passenger", zm, NOW)).toMatch(/carry passengers/);
    expect(serviceProblem(ok("Van"), "passenger", zm, NOW)).toBeNull();
    // a saved list from before motorbikes were removed still never lets one carry passengers
    expect(serviceProblem(ok("Motorbike"), "passenger", { ...zm, passengerVehicles: { ZM: ["Car", "Motorbike"] } }, NOW)).toMatch(/carry passengers/);
  });
  it("ride types are offered only where one of their vehicles is authorised", () => {
    const rides = [{ id: "ordinary" }, { id: "luxury" }] as RideType[];
    expect(authorisedRides(rides, ["Car", "SUV"]).map((r) => r.id)).toEqual(["ordinary", "luxury"]);
    expect(authorisedRides([{ id: "ordinary" }] as RideType[], ["Motorbike"])).toEqual([]);
  });
  it("car parcels and carpooling follow the country switches", () => {
    expect(serviceProblem(ok("Car"), "parcels", mergeMobility({ carParcels: { ZM: false } }), NOW)).toMatch(/Cars don't take parcels/);
    expect(serviceProblem(ok("Car", { serviceApprovals: { carpool: { status: "APPROVED" } } }), "carpool", C, NOW)).toMatch(/Carpooling isn't available/);
  });
});

describe("independent per-service approvals", () => {
  it("each service has its own state; a suspension names its reason", () => {
    const r = ok("Car", { serviceApprovals: { passenger: { status: "APPROVED" }, parcels: { status: "SUSPENDED", reason: "late deliveries" } } });
    expect(serviceProblem(r, "passenger", C, NOW)).toBeNull();
    expect(serviceProblem(r, "parcels", C, NOW)).toMatch(/suspended.*late deliveries/);
    expect(serviceProblem(ok("Car", { serviceApprovals: { passenger: { status: "PENDING" } } }), "passenger", C, NOW)).toMatch(/waiting for approval/);
  });
  it("verified riders from before approvals keep exactly the services they had", () => {
    expect(approvalOf({ kycStatus: "VERIFIED", vehicle: "Car", services: { passenger: true, parcels: true } }, "passenger").status).toBe("APPROVED");
    expect(approvalOf({ kycStatus: "VERIFIED", vehicle: "Car", services: { passenger: false, parcels: true } }, "passenger").status).toBe("NOT_REQUESTED");
    expect(approvalOf({ kycStatus: "SUBMITTED", vehicle: "Car", services: { parcels: true } }, "parcels").status).toBe("PENDING");
    expect(approvalOf({ kycStatus: "VERIFIED", vehicle: "Van" }, "cargo").status).toBe("APPROVED"); // no services saved: every delivery job
  });
  it("requesting doesn't lift a suspension; a vehicle change sends services back to review", () => {
    const sus = { passenger: { status: "SUSPENDED" as const, reason: "x" } };
    expect(requestServices("CAR", ["passenger", "parcels"], sus, NOW)).toMatchObject({ passenger: { status: "SUSPENDED" }, parcels: { status: "PENDING" } });
    expect(requestServices("CYCLIST", ["passenger"], {}, NOW)).toEqual({});
    const after = afterVehicleChange("TRUCK", { passenger: { status: "APPROVED" }, parcels: { status: "APPROVED" } }, NOW);
    expect(after.passenger?.status).toBe("PENDING");
    expect(after.parcels?.status).toBe("NOT_REQUESTED");
  });
});

describe("documents and licences", () => {
  it("cyclists are never asked for a licence, whatever a country rule says", () => {
    expect(requirementsFor("CYCLIST", C, "ZM").licence).toBe("none");
    const strict = mergeMobility({ requirements: { ZM: { CYCLIST: { licence: "required" } } } });
    expect(requirementsFor("CYCLIST", strict, "ZM").licence).toBe("none");
    expect(approvalProblems(ok("Bicycle"), "parcels", [], C, NOW)).toEqual([]);
  });
  it("passengers need licence, registration and insurance, and a licence class that covers the vehicle", () => {
    const r = ok("Car", { operator: { licenceClass: "A", licenceExpiryMs: NOW + YEAR } });
    const p = approvalProblems(r, "passenger", ["licenceFront", "vehicle"], C, NOW);
    expect(p.join(" ")).toMatch(/Vehicle registration.*is missing/);
    expect(p.join(" ")).toMatch(/Insurance certificate is missing/);
    expect(p.join(" ")).toMatch(/class A doesn't cover a Car/);
    expect(approvalProblems(ok("Car", { operator: { licenceClass: "B", licenceExpiryMs: NOW + YEAR } }), "passenger", ["licenceFront", "blueBook", "insurance", "vehicle"], C, NOW)).toEqual([]);
    expect(approvalProblems(ok("Car", { operator: { licenceClass: "B", licenceExpiryMs: NOW - 1 } }), "passenger", ["licenceFront", "blueBook", "insurance", "vehicle"], C, NOW)).toContain("The licence has expired.");
  });
  it("an expired licence or insurance blocks work; reminders pick the earliest expiry", () => {
    expect(serviceProblem(ok("Car", { operator: { licenceExpiryMs: NOW - 1 } }), "passenger", C, NOW)).toMatch(/licence has expired/);
    expect(serviceProblem(ok("Car", { operator: { insuranceExpiryMs: NOW - 1 } }), "passenger", C, NOW)).toMatch(/insurance has expired/);
    expect(nextExpiry({ licenceExpiryMs: NOW + 40 * 86_400_000, insuranceExpiryMs: NOW + 6 * 86_400_000 }, NOW)).toEqual({ doc: "insurance", days: 6 });
    expect(nextExpiry({}, NOW)).toBeNull();
  });
  it("cleans operator details and refuses bad dates", () => {
    expect(cleanOperator({ licenceClass: " b ", licenceExpiry: "2028-05-01", licenceNumber: "abc 123!" }, NOW).out).toMatchObject({ licenceClass: "B", licenceNumber: "ABC 123" });
    expect(cleanOperator({ licenceExpiry: "soon" }, NOW).problem).toMatch(/licence expiry date.*day\/month\/year/);
  });
});

describe("parcel load ranges", () => {
  it("no truck or van for a 1 kg parcel; no bicycle, motorbike or car for cargo", () => {
    expect(loadProblem(C, "Small truck", "Under 1 kg")).toMatch(/start at 100 kg/);
    expect(loadProblem(C, "Van", "Under 1 kg")).toMatch(/start at 5 kg/);
    expect(loadProblem(C, "Van", "5–10 kg")).toBeNull();
    expect(loadProblem(C, "Motorbike", "Under 1 kg")).toBeNull();
    expect(loadProblem(C, "Bicycle", "5–10 kg")).toMatch(/Too heavy/);
    expect(loadProblem(C, "Car", "100–500 kg")).toMatch(/Too heavy/);
    expect(loadProblem(C, "Heavy truck", "1–3 t")).toBeNull();
  });
  it("dimensions must fit, in any orientation", () => {
    expect(loadProblem(C, "Motorbike", "1–2 kg", cleanDims({ lengthCm: 40, widthCm: 55, heightCm: 30 }))).toBeNull();
    expect(loadProblem(C, "Motorbike", "1–2 kg", cleanDims({ lengthCm: 200, widthCm: 20, heightCm: 20 }))).toMatch(/Too big/);
    expect(cleanDims({ lengthCm: "x" })).toBeNull();
  });
  it("limits are configurable and a category is offered only if one of its vehicles fits", () => {
    const c = mergeMobility({ vehicleLimits: { Van: { minKg: 0, maxKg: 1000 } } });
    expect(loadProblem(c, "Van", "Under 1 kg")).toBeNull();
    expect(categoryTakes(C, ["Pickup", "Van"], "Under 1 kg")).toBe(false);
    expect(categoryTakes(C, ["Car", "SUV"], "Under 1 kg")).toBe(true);
  });
  it("parcel jobs: load, service approval and the rider's own switch", () => {
    const job = { weightBand: "Under 1 kg", cargo: false };
    expect(parcelJobProblem(ok("Small truck"), job, C, NOW)).toMatch(/start at 100 kg/);
    expect(parcelJobProblem(ok("Car", { serviceApprovals: { passenger: { status: "APPROVED" } } }), job, C, NOW)).toMatch(/Ask for Parcels/);
    expect(parcelJobProblem(ok("Car", { services: { parcels: false } }), job, C, NOW)).toMatch(/Turn on Parcels/);
    expect(parcelJobProblem({ accountStatus: "ACTIVE", vehicle: "Bicycle" }, job, C, NOW)).toBeNull(); // legacy: no services saved → keeps parcels
    expect(parcelJobProblem({ accountStatus: "ACTIVE", vehicle: "Motorbike" }, job, C, NOW)).toBeNull();
    expect(parcelJobProblem({ accountStatus: "ACTIVE", vehicle: "Van" }, { weightBand: "100–500 kg", cargo: true }, C, NOW)).toBeNull();
  });
});

describe("driver reliability", () => {
  const R = DEFAULT_MOBILITY.reliability;
  it("warns, then restricts, then flags for review; exempt reasons never count", () => {
    let cur: any = null;
    const add = (reason: any) => { const o = addReliability(cur, { kind: "CANCEL", reason, atMs: NOW }, R, NOW); cur = o.next; return o; };
    for (let i = 0; i < 6; i++) expect(add("SAFETY").restrict).toBe(false);
    expect(add("PERSONAL").warn).toBe(false);
    expect(add("PERSONAL").warn).toBe(true);
    add("TOO_FAR");
    const r4 = add("OTHER");
    expect(r4.restrict).toBe(true);
    expect(cur.restrictedUntilMs).toBe(NOW + R.restrictHours * 3_600_000);
    expect(serviceProblem(ok("Car", { reliability: cur }), "passenger", C, NOW)).toMatch(/paused/);
    expect(serviceProblem(ok("Car", { reliability: cur }), "passenger", C, cur.restrictedUntilMs + 1)).toBeNull();
    add("OTHER"); add("OTHER");
    expect(add("OTHER").review).toBe(true);
  });
  it("old events drop out of the window; fake arrivals restrict; scores start at 80", () => {
    const old = { events: Array.from({ length: 5 }, () => ({ kind: "CANCEL" as const, reason: "OTHER" as const, atMs: NOW - 30 * 86_400_000 })) };
    expect(addReliability(old, { kind: "CANCEL", reason: "OTHER", atMs: NOW }, R, NOW).avoidable).toBe(1);
    let cur: any = null;
    for (let i = 0; i < 3; i++) cur = addReliability(cur, { kind: "FAKE_ARRIVAL", atMs: NOW }, R, NOW).next;
    expect(cur.restrictedUntilMs).toBeGreaterThan(NOW);
    expect(reliabilityScore(null)).toBe(80);
    expect(reliabilityScore({ events: [{ kind: "ACCEPT", atMs: NOW }, { kind: "COMPLETE", atMs: NOW }] })).toBe(82);
  });
  it("dispatch checks the mobility rules when given them", () => {
    const trip = { countryCode: "ZM", passengerUid: "p", categoryVehicles: ["Car"], categoryId: "ordinary" };
    const d = ok("Car", { serviceApprovals: { passenger: { status: "PENDING" } } });
    expect(driverProblem(d as any, trip, "d", 0)).toBeNull();                          // legacy callers unchanged
    expect(driverProblem(d as any, trip, "d", 0, { cfg: C, nowMs: NOW })).toMatch(/waiting for approval/);
  });
});

describe("rider sign-up dates as people type them", () => {
  it("day-first dates are read day-first; impossible years and months are refused with the field named", async () => {
    const { cleanOperator } = await import("../src/mobility/model");
    const now = Date.UTC(2026, 11, 18);
    expect(cleanOperator({ licenceExpiry: "26/03/2029" }, now).out.licenceExpiryMs).toBe(Date.UTC(2029, 2, 26));
    expect(cleanOperator({ licenceExpiry: "2029-03-26" }, now).out.licenceExpiryMs).toBe(Date.parse("2029-03-26"));
    expect(cleanOperator({ insuranceExpiry: "05.11.2027" }, now).out.insuranceExpiryMs).toBe(Date.UTC(2027, 10, 5));
    expect(cleanOperator({ licenceExpiry: "26/03/3029" }, now).problem).toMatch(/licence expiry date/);
    expect(cleanOperator({ roadworthyExpiry: "12/26/2027" }, now).problem).toMatch(/roadworthiness expiry date/);
  });
});
